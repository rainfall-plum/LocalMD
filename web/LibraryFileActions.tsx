import { flushSync } from 'react-dom'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CopyPlus, FilePenLine, FilePlus2, FolderInput, FolderOpen, FolderPlus, Search, Trash2 } from 'lucide-react'
import type { ActiveRenameProof, FileAction } from '../src/contracts'
import { api, ApiError, message, type Catalog, type Entry } from './api'
import { revealLibraryEntry } from './explorerReveal'
import { ChoiceSelect } from './ChoiceSelect'
import { Panel, PanelActions } from './Panel'
import { workspace as ws, type FileReceipt } from './workspace'
import { tools, type View } from './libraryToolsEvent'
import './libraryFileActions.css'

const labels = { create:'新建文档', copy:'复制文档', move:'移动文档', rename:'重命名', folder:'新建文件夹', trash:'移到回收站', restore:'还原', reveal:'在资源管理器中打开' }
const actionIcons = { create:FilePlus2, folder:FolderPlus, copy:CopyPlus, move:FolderInput, rename:FilePenLine, trash:Trash2 }
const fileApi = '/library/files'

export function FileTools({view,done,onComplete=done}:{view:View;done:()=>void;onComplete?:(receipt:FileReceipt)=>void}) {
  const writableRoots = ws.catalog.roots.filter(r=>r.access==='edit')
  const [root,setRoot] = useState(view.root ?? writableRoots[0]?.id ?? '')
  const source = view.path ?? ''
  const action = view.action as FileAction
  const creating = action==='create' || action==='folder'
  const trash = action==='trash'
  const renaming = action==='rename'
  const parentEnd = source.lastIndexOf('/')+1
  const originalName = renaming ? source.slice(parentEnd) : source
  const [value,setValue] = useState(creating ? (source ? source+'/' : '') : originalName)
  const [templates,setTemplates] = useState<string[]>([])
  const [template,setTemplate] = useState('')
  const [error,setError] = useState('')
  const [templateError,setTemplateError] = useState('')
  const [templateAttempt,setTemplateAttempt] = useState(0)
  const [busy,setBusy] = useState(false)
  const lock = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const templateTrigger = useRef<HTMLButtonElement>(null)
  const templateRetry = useRef<HTMLButtonElement>(null)
  const returnToRetry = useRef(false)
  const formId = useId()
  const hintId = useId()
  const errorId = useId()
  useEffect(()=>{
    if(action!=='create')return
    const controller = new AbortController()
    api<string[]>('/library/templates','GET',undefined,false,controller.signal)
      .then(values=>{
        if(!controller.signal.aborted){returnToRetry.current=false;setTemplates(values)}
      })
      .catch(e=>{if(!controller.signal.aborted)setTemplateError(message(e))})
    return ()=>controller.abort()
  },[action,templateAttempt])
  useLayoutEffect(()=>{
    if(!templateError || !returnToRetry.current)return
    returnToRetry.current=false
    if(document.activeElement===templateTrigger.current)
      templateRetry.current?.focus({preventScroll:true})
  },[templateError])

  function retryTemplates(from:HTMLButtonElement){
    // The error row disappears while loading. Keep its keyboard position on
    // the stable picker and only restore Retry if the user has not moved away.
    const picker=templateTrigger.current
    if(document.activeElement===from && picker){
      picker.focus({preventScroll:true})
      returnToRetry.current=document.activeElement===picker
    }
    setTemplateError('')
    setTemplateAttempt(n=>n+1)
  }
  useEffect(()=>{
    const el = input.current
    if(!el)return
    el.focus({preventScroll:true})
    if (!creating && !trash) {
      const end = !view.folder && /\.(?:md|markdown)$/i.test(originalName) ? originalName.lastIndexOf('.') : originalName.length
      el.setSelectionRange(renaming ? 0 : parentEnd,end)
    }
  },[creating,trash,view.folder,originalName,renaming,parentEnd])
  const target = value.trim()
  const renameError = renaming && (/[\\/]/.test(target) || /^\.{1,2}$/.test(target))
    ? '请输入单个有效的名称，重命名不会改变所在目录。' : ''
  const suffix = renaming ? source.match(/\.(?:md|markdown)$/i)?.[0] ?? '.md' : '.md'
  const completedName = !view.folder && !['folder','trash'].includes(action) && !/\.(?:md|markdown)$/i.test(target) ? target+suffix : target
  // A rename edits only the leaf name. Keep the original parent path for the
  // existing identity/lease checks and file transaction; movement stays explicit.
  const completed = renaming ? source.slice(0,parentEnd)+completedName : completedName
  const allowed = !!root && (trash ? !!source : !!target && !renameError && !target.endsWith('/') && (creating || completed!==source))
  const id = useId()
  async function submit(){
    // Keep the initiating field/button focused while the transaction is in flight.
    // The synchronous lock prevents repeated keyboard submits and clicks.
    if(lock.current || !allowed)return
    if(!trash&&view.expectedDocId&&!ws.matchesFileSource(root,source,view.expectedDocId)){
      setError('文档位置已变化或原位置已被其他文件占用。请关闭当前窗口，重新选择文档。');return
    }
    lock.current=true;setBusy(true);setError('')
    let res: {file?: Entry} | undefined
    try {
      if (trash) await ws.recycleDocument(root,source,view.expectedDocId)
      else {
        const perform=async(editor?:ActiveRenameProof)=>{
          try{return await api<{file?:Entry}>(fileApi,'POST',{action,root,source,target:completed,template:template||undefined,expectedDocId:view.expectedDocId,editor})}
          catch(error){
            if(!editor||error instanceof ApiError)throw error
            // A transport failure may follow a successful rename. Resolve it
            // once by exact identity and destination, never blindly replay POST.
            const catalog=await api<Catalog>('/catalog').catch(()=>undefined)
            const file=catalog?.docs.find(d=>d.docId===view.expectedDocId&&d.rootId===root&&d.path===completed)
            if(file)return {file}
            throw new Error('重命名结果尚未确认。已保留编辑内容，请刷新目录核对后再试。')
          }
        }
        if(action==='rename'&&!view.folder)res=await ws.renameDocument(root,source,completed,view.expectedDocId,perform)
        else{
          if(action==='rename'||action==='move'){
            await ws.awaitOwnClosingReleases(root,source,view.expectedDocId,!!view.folder)
            if(view.expectedDocId&&!ws.matchesFileSource(root,source,view.expectedDocId))
              throw new Error('文档位置已变化，请重新选择文档。')
          }
          res=await perform()
        }
      }
    } catch(e){
      setError(message(e));lock.current=false;setBusy(false)
      return
    }
    const receipt:FileReceipt={label:labels[action],file:action==='create'||action==='copy'?res?.file:undefined}
    if (action === 'move' && res?.file && source.split('/').slice(0,-1).join('/') !== res.file.path.split('/').slice(0,-1).join('/')) {
      // Let Panel return focus to the invoking row before the catalog removes it.
      // Only follow that exact row in the file tree, never a recent item or another control.
      flushSync(done)
      const row = document.activeElement
      const tree = row?.closest('.sidebar > .tree-body')
      if (tree && row instanceof HTMLButtonElement && row.dataset.menuDoc === res.file.docId &&
          document.hasFocus() && !document.querySelector('dialog[open]')) {
        const parent = [root, ...source.split('/').slice(0,-1)].join('/')
        const folder = tree.querySelector<HTMLButtonElement>(`[data-menu-folder="${CSS.escape(parent)}"]`)
        if (folder?.getClientRects().length) folder.focus({preventScroll:true})
      }
    } else flushSync(()=>onComplete(receipt))
    ws.fileCommitted(receipt)
  }
  const pathHint = action==='rename' && view.folder ? '文件夹只能在同一目录内改名。请先关闭其中已打开的编辑标签。' :
    action==='rename' ? (ws.persistenceMode==='direct'?'仅重命名当前文档；打开时会先确认原文件已保存，再重命名。':'仅重命名当前文档；打开时会先核对并保留未保存草稿。') :
    action==='move' ? '请先关闭相关编辑标签。更改路径后，请检查文档中的相对链接。' :
    '用 / 分隔已有目录；同名文件不会被覆盖。'
  return <Panel title={labels[action]} variant={trash?'confirm':'form'} lightDismiss subtitle={creating || trash || renaming ? undefined : root+'/'+source} onDismiss={()=>{if(!lock.current)done()}}>
    <div className="dialog-content file-action-content">
      {trash ? <><p className="file-trash-path">{root}/{source}</p><p>本页已打开的文档会先保存再关闭。可在「设置 → 存储与维护 → 回收站」还原。</p></> :
        <form id={formId} className="file-action-form" onSubmit={e=>{e.preventDefault();void submit()}}>
          <div className="file-field">
            <label htmlFor={id}>{renaming ? (view.folder?'文件夹名':'文件名') : '目标相对路径'}</label>
            <input id={id} ref={input} aria-describedby={hintId+(renameError?' '+errorId:'')} aria-invalid={!!renameError||undefined} readOnly={busy} autoComplete="off" spellCheck={false}
              placeholder={renaming ? (view.folder?'例如：工作记录':'例如：周报') : action==='folder'?'例如：工作记录':'例如：工作记录/周报'} value={value}
              onKeyDown={e=>{if(e.key==='Enter' && (e.nativeEvent.isComposing||e.nativeEvent.keyCode===229))e.preventDefault()}}
              onChange={e=>{setValue(e.target.value);setError('')}}/>
            <small id={hintId}>{pathHint}</small>
          </div>
          {creating && <div className="file-choice-row"><span>文档根目录</span>
            <ChoiceSelect label="文档根目录" options={writableRoots.map(r=>({value:r.id,label:r.id}))} value={root} disabled={busy||!writableRoots.length}
              onChange={v=>{setRoot(v);setError('')}}/></div>}
          {action==='create' && <div className="file-choice-row" onBlur={()=>{returnToRetry.current=false}}><span>文档模板</span>
            <ChoiceSelect label="文档模板" triggerRef={templateTrigger} options={[{value:'',label:'空白文档'},...templates.map(t=>({value:t,label:t.replace(/\.md$/i,'')}))]} value={template}
              disabled={busy} onChange={v=>{setTemplate(v);setError('')}}/></div>}
          {templateError && <div className="file-template-error" role="alert"><span>模板未能载入：{templateError}</span>
            <button type="button" ref={templateRetry} onClick={e=>retryTemplates(e.currentTarget)} disabled={busy}>重试</button></div>}
        </form>}
      {(error||renameError) && <p id={errorId} role="alert" className="panel-error-text file-error">{error||renameError}</p>}
    </div>
    <PanelActions><button type="button" className="plain" disabled={busy} onClick={done}>取消</button>
      {trash ? <button type="button" className="plain danger file-operation-submit" disabled={!allowed} aria-disabled={busy||undefined} aria-busy={busy||undefined} onClick={()=>void submit()}>{busy?'正在移入…':labels[action]}</button> :
      <button type="submit" form={formId} className="primary file-operation-submit" disabled={!allowed} aria-disabled={busy||undefined} aria-busy={busy||undefined}>{busy?'正在处理…':labels[action]}</button>}
    </PanelActions>
  </Panel>
}

export function FileCommands({root,path,folder,expectedDocId,expectedFolderId,run,generatedIndex}:{root:string;path:string;folder?:boolean;expectedDocId?:string;expectedFolderId?:string;generatedIndex?:boolean;run:(f:()=>void)=>void}){
  const writable=ws.catalog.roots.find(r=>r.id===root)?.access==='edit'
  const actions:(keyof typeof actionIcons)[] = folder ? (path?['create','folder','rename']:['create','folder']) : ['copy','move','rename','trash']
  return <>
    <hr role="separator"/>
    {folder && <button role="menuitem" tabIndex={-1} onClick={()=>run(()=>tools({action:'search',root,path}))}><Search/>在此目录搜索</button>}
    {writable && !generatedIndex && actions.map(action=>{const Icon=actionIcons[action];return <button key={action} role="menuitem" tabIndex={-1}
      className={action==='trash'?'file-destructive':undefined} onClick={()=>run(()=>tools({root,path,folder:folder&&action==='rename',action,expectedDocId}))}><Icon/>{labels[action]}</button>})}
    <button role="menuitem" tabIndex={-1} onClick={e=>run(()=>void revealLibraryEntry(e.nativeEvent,root,path,expectedDocId,expectedFolderId).catch(e=>ws.notify(message(e),true)))}><FolderOpen/>{labels.reveal}</button>
  </>
}
