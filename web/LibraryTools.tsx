import { useEffect, useRef, useState } from 'react'
import { FilePlus2, FolderPlus, Search, Settings2, Trash2, FolderOpen, ArrowLeft, ArrowRight, BookOpen } from 'lucide-react'
import type { FileAction, Hit } from '../src/contracts'
import { api, fullPath, message, sizeOf, type Entry } from './api'
import { workspace as ws } from './workspace'
import { Panel, PanelActions } from './Panel'
import { readPref, writePref } from './navPrefs'
import { startup } from './libraryState'
import './library.css'

type View={action: FileAction|'search'|'home'|'manage'; root?:string; path?:string; folder?:boolean}
export function tools(view:View={action:'home'}) {
  window.dispatchEvent(new CustomEvent('localmd:tools',{detail:view}))
}
type Usage={images:number;logs:number;canOpenLogs:boolean;draftDocs:{doc:string;count:number;modified:number}[];documents:number;bytes:number;database:number;versions:{count:number;bytes:number};drafts:{count:number;bytes:number};offline:string[];pending:number;recycled:{root:string;original:string;token:string}[]}
const labels={create:'新建文档',copy:'复制文档',move:'移动文档',rename:'重命名',folder:'新建文件夹',trash:'移到回收站',restore:'还原',reveal:'在资源管理器中打开'}
const join=(base:string,name:string)=>base?base+'/'+name:name
const parent=(source:string)=>source.split('/').slice(0,-1).join('/')
const fileApi='/library/files'
function FullSearch({view,done,onNavigate}:{view:View;done:()=>void;onNavigate:()=>void}){
  const [q,setQ]=useState('')
  const [prefix,setPrefix]=useState(view.root?join(view.root,view.path??'').replace(/\/$/,''):'')
  const [options,setOptions]=useState({caseSensitive:false,whole:false,regex:false})
  const [hits,setHits]=useState<Hit[]>([])
  const [status,setStatus]=useState('')
  const [history,setHistory]=useState(()=>readPref<string[]>('searches',[],v=>Array.isArray(v)&&v.every(x=>typeof x==='string')))
  const controller=useRef<AbortController|null>(null)
  useEffect(()=>()=>controller.current?.abort(),[])
  async function run(){
    if(!q.trim())return
    controller.current?.abort()
    const request=controller.current=new AbortController()
    setHits([]);setStatus('搜索中…')
    try{
      const res=await api<{hits:Hit[];skipped:number;limited:boolean}>('/library/search','POST',{q,prefix,...options},false,request.signal)
      if(request.signal.aborted)return
      setHits(res.hits)
      setStatus((res.limited?'显示前 ':'')+res.hits.length+' 行匹配'+(res.skipped?' · 跳过 '+res.skipped+' 份不可读或过大的文档':''))
      const recent=[q,...history.filter(t=>t!==q)].slice(0,6)
      setHistory(recent);writePref('searches',recent)
    }catch(e){if(!request.signal.aborted)setStatus(message(e))}
  }
  return <Panel title="全文搜索" leading={<Search size={18}/>} onDismiss={done} wide>
    <div className="dialog-content library-fields">
      <form onSubmit={e=>{e.preventDefault();void run()}} className="library-row">
        <input aria-label="搜索正文" placeholder="输入关键词，按 Enter 搜索" maxLength={128} value={q} onChange={e=>setQ(e.target.value)} ref={focusInput}/>
        <button className="primary" disabled={!q.trim()}>搜索</button>
        {status==='搜索中…'&&<button className="plain" type="button" onClick={()=>{controller.current?.abort();setStatus('搜索已停止')}}>停止</button>}
      </form>
      <div className="library-row"><select aria-label="搜索范围" value={prefix} onChange={e=>setPrefix(e.target.value)}>
        <option value="">所有目录</option>
        {ws.catalog.roots.map(r=><option key={r.id}>{r.id}</option>)}
        {ws.catalog.folders?.map(d=><option key={d.rootId+'/'+d.path}>{d.rootId+'/'+d.path}</option>)}
      </select>
      {(['caseSensitive','whole','regex'] as const).map((key,i)=><label key={key}><input type="checkbox" checked={options[key]} onChange={e=>setOptions({...options,[key]:e.target.checked})}/>{['区分大小写','全字','正则'][i]}</label>)}</div>
      <small>{options.regex?'正则模式每行检索前 2,048 个字符。':'检索磁盘上已保存的正文、标题和代码。'} 点击结果在分屏源码中定位。</small>
      {!hits.length&&history.length>0&&<div className="library-row">{history.map(h=><button className="plain" key={h} onClick={()=>setQ(h)}>{h}</button>)}<button onClick={()=>{writePref('searches',[]);setHistory([])}}>清空记录</button></div>}
      <span role="status">{status}</span>
      <div>{hits.map((hit,i)=>{
        const file=ws.catalog.docs.find(d=>d.docId===hit.docId)
        const at=hit.excerpt.indexOf(hit.match)
        return file&&<button key={i} className="library-hit" onClick={()=>{done();onNavigate();void ws.jump(file,hit.line,hit.match)}}>
          <small>{fullPath(file)} · 第 {hit.line} 行</small>
          <span>{hit.excerpt.slice(0,at)}<mark>{hit.match}</mark>{hit.excerpt.slice(at+hit.match.length)}</span>
        </button>
      })}</div>
    </div>
  </Panel>
}
function focusInput(node:HTMLInputElement|null){if(node)requestAnimationFrame(()=>node.focus())}

function LibraryHome({done}:{done:()=>void}){
  const [usage,setUsage]=useState<Usage>()
  const [error,setError]=useState('')
  const [audit,setAudit]=useState<{unreadable:string[];candidates:string[]}>()
  const [checking,setChecking]=useState(false)
  const [start,setStart]=useState(startup)
  function refresh(){api<Usage>('/library/usage').then(setUsage).catch(e=>setError(message(e)))}
  useEffect(refresh,[])
  function diagnosticReport(value:Usage){
    const {offline,recycled,draftDocs,...summary}=value
    const report={...summary,offline:offline.length,recycleCount:recycled.length,watching:ws.online,unreadable:audit?.unreadable.length,candidates:audit?.candidates.length}
    const href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
    const a=document.createElement('a')
    a.href=href;a.download='localmd-diagnostics.json';a.click()
    window.setTimeout(()=>URL.revokeObjectURL(href),1000)
  }
  async function restore(root:string,token:string){
    try{await api(fileApi,'POST',{action:'restore',root,token});await ws.refresh();refresh()}
    catch(e){setError(message(e))}
  }
  return <Panel title="文库与工作区" leading={<BookOpen size={18}/>} onDismiss={done}>
    <div className="dialog-content library-fields">
      <div className="library-row">
        <button className="plain" onClick={()=>tools({action:'create'})}><FilePlus2 size={15}/>新建文档</button>
        <button className="plain" onClick={()=>tools({action:'folder'})}><FolderPlus size={15}/>新建文件夹</button>
        <button className="plain" onClick={()=>tools({action:'search'})}><Search size={15}/>全文搜索</button>
      </div>
      <label className="library-row"><Settings2 size={16}/>启动时<select value={start} onChange={e=>{setStart(e.target.value);writePref('startup',e.target.value);ws.rememberSession()}}>
        {start.startsWith('doc:')&&start!=='doc:'+ws.active?.id&&<option value={start}>指定文档 · {ws.catalog.docs.find(d=>d.docId===start.slice(4))?.path??'暂不可用'}</option>}
        {ws.active&&<option value={'doc:'+ws.active.id}>打开当前文档 · {ws.active.file.path}</option>}
        <option value="latest">打开最近修改的文档</option><option value="resume">恢复上次工作区</option><option value="blank">空白工作区</option>
      </select></label>
      <div className="library-row">
        <button className="plain" disabled={!ws.back.length} onClick={()=>{done();ws.travel(-1)}}><ArrowLeft size={15}/>后退</button>
        <button className="plain" disabled={!ws.forward.length} onClick={()=>{done();ws.travel(1)}}>前进<ArrowRight size={15}/></button>
        <button className="plain" onClick={()=>{done();ws.makeToc()}} disabled={!ws.active?.editable}>生成或更新目录</button>
      </div>
      {usage&&<>
        <WritingOptions done={done}/>
        <strong>存储与维护</strong>
        <dl className="panel-details">
          <dt>Markdown</dt><dd>{usage.documents} 份 · {sizeOf(usage.bytes)}</dd>
          <dt>版本快照</dt><dd>{usage.versions.count} 个 · {sizeOf(usage.versions.bytes)}</dd>
          <dt>草稿与基线</dt><dd>{usage.drafts.count} 个 · {sizeOf(usage.drafts.bytes)}</dd>
          <dt>图片库</dt><dd>{sizeOf(usage.images)}</dd>
          <dt>运行日志</dt><dd>{sizeOf(usage.logs)}</dd>
          <dt>文件监听</dt><dd>{ws.online?'已连接':'正在重连'}</dd>
          <dt>数据库</dt><dd>{sizeOf(usage.database)}</dd>
          <dt>待核对保存</dt><dd>{usage.pending}</dd>
          <dt>离线目录</dt><dd>{usage.offline.join('、')||'无'}</dd>
        </dl>
        <div className="library-row">
          <button className="plain" disabled={checking} onClick={()=>{
            setChecking(true)
            api<NonNullable<typeof audit>>('/library/audit').then(setAudit).catch(e=>setError(message(e))).finally(()=>setChecking(false))
          }}>{checking?'检查中…':'检查文档和图片'}</button>
          <button className="plain" onClick={()=>diagnosticReport(usage)}>导出诊断摘要</button>
          {usage.canOpenLogs&&<button className="plain" onClick={()=>void api('/library/logs','POST').catch(e=>setError(message(e)))}>打开日志</button>}
        </div>
        {audit&&<details open><summary>{audit.unreadable.length} 份不可读或过大 · {audit.candidates.length} 张图片未在当前文档中找到引用</summary>
          <small>扫描仅供核对，历史版本、草稿和离线文档仍可能引用图片。</small>
          {audit.unreadable.map(id=><p key={id}>{ws.catalog.docs.find(d=>d.docId===id)?.path}</p>)}
          {audit.candidates.map(name=><p key={name} style={{overflowWrap:'anywhere'}}>{name}</p>)}
        </details>}
        {usage.draftDocs.length>0&&<details><summary>含草稿的文档 · {usage.draftDocs.length}</summary>
          {usage.draftDocs.map(r=>{
            const file=ws.catalog.docs.find(d=>d.docId===r.doc)
            return file&&<button key={r.doc} className="library-hit" onClick={()=>{done();void ws.open(file,false,()=>ws.dialog('drafts'))}}>{fullPath(file)} · {new Date(r.modified).toLocaleString()}</button>
          })}
        </details>}
        <strong>回收站 · {usage.recycled.length}</strong>
        {usage.recycled.map(r=><div key={r.token} className="library-row"><span className="truncate">{r.root}/{r.original}</span>
          <button className="plain push" onClick={()=>void restore(r.root,r.token)}>还原</button></div>)}
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </Panel>
}

function FileTools({view,done}:{view:View;done:()=>void}){
  const [root,setRoot]=useState(view.root??ws.catalog.roots.find(r=>r.access==='edit')?.id??'')
  const source=view.path??''
  const action=view.action as FileAction
  const creating=action==='create'||action==='folder'
  const [value,setValue]=useState(creating?join(source,''):source)
  const [templates,setTemplates]=useState<string[]>([])
  const [template,setTemplate]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{if(action==='create')api<string[]>('/library/templates').then(setTemplates).catch(e=>setError(message(e)))},[])
  async function submit(){
    if(busy)return
    let target=value.trim()
    if(action!=='folder'&&!view.folder&&!/\.(?:md|markdown)$/i.test(target))target+='.md'
    setBusy(true)
    try{
      const res=await api<{file?:Entry}>(fileApi,'POST',{action,root,target,source,template:template||undefined})
      done()
      await ws.refresh()
      if(res.file && (action==='create'||action==='copy'))void ws.open(res.file)
      ws.notify(labels[action]+'成功')
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  return <Panel title={labels[action]} subtitle={creating?undefined:root+'/'+source} onDismiss={()=>{if(!busy)done()}}>
    <div className="dialog-content library-fields">
      {creating&&<label>文档根目录<select value={root} onChange={e=>setRoot(e.target.value)}>
        {ws.catalog.roots.filter(r=>r.access==='edit').map(r=><option key={r.id}>{r.id}</option>)}
      </select></label>}
      {action==='create'&&<label>文档模板<select value={template} onChange={e=>setTemplate(e.target.value)}><option value="">空白文档</option>
        {templates.map(t=><option key={t} value={t}>{t.replace(/\.md$/,'')}</option>)}</select></label>}
      {action==='trash'?<p>文档会移到本机回收站，可在「文库与工作区」中还原。</p>:<>
        <label>目标相对路径<input ref={focusInput} placeholder="例如 工作记录/周报" value={value} onChange={e=>setValue(e.target.value)}/></label>
        <small>使用 / 分隔已有目录。不会覆盖同名文件。移动或改名前，请关闭相关编辑标签并检查相对链接。</small>
      </>}
      {error&&<p role="alert" className="panel-error-text">{error}</p>}
    </div>
    <PanelActions><button className="plain" disabled={busy} onClick={done}>取消</button><button className="primary" disabled={busy||!root||!value.trim()||value.endsWith('/')} onClick={()=>void submit()}>{labels[action]}</button></PanelActions>
  </Panel>
}
export function LibraryTools({onNavigate}:{onNavigate:()=>void}){
  const [view,setView]=useState<View>()
  useEffect(()=>{
    const listener=(e:Event)=>setView((e as CustomEvent<View>).detail)
    function key(e:KeyboardEvent){
      if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='f'&&!document.querySelector('dialog[open]')){
        e.preventDefault();tools({action:'search'})
      }
    }
    window.addEventListener('localmd:tools',listener)
    window.addEventListener('keydown',key)
    return ()=>{window.removeEventListener('localmd:tools',listener);window.removeEventListener('keydown',key)}
  },[])
  const done=()=>setView(undefined)
  if(!view)return null
  if(view.action==='home')return <LibraryHome done={done}/>
  if(view.action==='search')return <FullSearch view={view} done={done} onNavigate={onNavigate}/>
  return <FileTools key={view.action} view={view} done={done}/>
}

export function FileCommands({root,path,folder,run}:{root:string;path:string;folder?:boolean;run:(f:()=>void)=>void}){
  const actions:FileAction[]=folder?['create','folder']:['copy','move','trash']
  if(path)actions.push('rename')
  const writable=ws.catalog.roots.find(r=>r.id===root)?.access==='edit'
  return <>
    {folder&&<button role="menuitem" onClick={()=>run(()=>tools({action:'search',root,path}))}><Search/>在此目录搜索</button>}
    {writable&&actions.map(action=><button role="menuitem" key={action} onClick={()=>run(()=>tools({root,path,folder:folder&&action==='rename',action}))}>
      {action==='trash'?<Trash2/>:action==='folder'?<FolderPlus/>:<FilePlus2/>}{labels[action]}</button>)}
    <button role="menuitem" onClick={()=>run(()=>void api(fileApi,'POST',{action:'reveal',root,source:path}).catch(e=>ws.notify(message(e),true)))}><FolderOpen/>{labels.reveal}</button>
  </>
}

function WritingOptions({done}:{done:()=>void}){
  const [highlight,setHighlight]=useState(()=>readPref('highlightLine',false,x=>typeof x==='boolean'))
  const [align,setAlign]=useState(()=>readPref('imageAlign','left',x=>['left','center','right'].includes(String(x))))
  return <div className="library-row">
    <button className="plain" disabled={!ws.active} onClick={()=>{done();window.dispatchEvent(new Event('localmd:focus'))}}>专注写作</button>
    <label><input type="checkbox" checked={highlight} onChange={e=>{
      setHighlight(e.target.checked);writePref('highlightLine',e.target.checked);window.dispatchEvent(new Event('localmd:writing'))
    }}/>高亮当前段落</label>
    <label>独立图片<select value={align} onChange={e=>{
      setAlign(e.target.value);writePref('imageAlign',e.target.value);window.dispatchEvent(new Event('localmd:writing'))
    }}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label>
  </div>
}
