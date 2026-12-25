import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { FileText, Folder, Save, RefreshCcw, Copy } from 'lucide-react'
import { copyValue } from './filePaths'
import type { DirectoryBuffer, DirectoryChild } from './directoryPageState'
import { workspace as ws } from './workspace'
import './directoryPage.css'

import { NotePreview } from './DirectoryMarkdown'
function NoteSlot({model,after,label,last,editable,value}:{model:DirectoryBuffer;after:string|null;label:string;last:boolean;editable:boolean;value:string}){
  const [editing,setEditing]=useState(false)
  const field=useRef<HTMLTextAreaElement>(null)
  const button=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{if(editing&&field.current){field.current.style.height='auto';field.current.style.height=field.current.scrollHeight+'px'}},[editing,value])
  useLayoutEffect(()=>{if(editing)field.current?.focus({preventScroll:true})},[editing])
  if(!editable&&!value)return null
  return <div className="directory-slot" data-filled={!!value||undefined} data-tail={last||undefined}>
    {editing&&editable?<textarea ref={field} rows={1} aria-label={label} value={value} placeholder="写下说明，支持 Markdown"
      onChange={e=>model.edit(after,e.target.value)} onCompositionStart={()=>model.composition(true)} onCompositionEnd={()=>model.composition(false)}
      onBlur={()=>{model.composition(false);setEditing(false)}} onKeyDown={e=>{
        if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();setEditing(false);requestAnimationFrame(()=>button.current?.focus({preventScroll:true}))}
      }}/>:editable?<button ref={button} type="button" className="directory-note" aria-label={label} onClick={()=>setEditing(true)}>
      {value?<NotePreview text={value}/>:<span className="directory-placeholder">{last?'写下目录说明…':'在这里添加说明'}</span>}
    </button>:<div className="directory-note read-only"><NotePreview text={value}/></div>}
  </div>
}
// A row's child and note values are stable for an edit to an unrelated row.
const DirectoryRow=memo(function DirectoryRow({child,model,tail,editable,text}:{child:DirectoryChild;model:DirectoryBuffer;tail:boolean;editable:boolean;text:string}){
  function open(){
    if(child.kind==='folder'){
      // The id in the displayed entry is the authority, not a recycled path.
      void ws.openFolder({root:model.data.root,path:child.path,folderId:child.id.slice(2)});return
    }
    const file=ws.catalog.docs.find(f=>f.docId===child.docId)
    if(file){void ws.open(file);return}
    ws.notify('这份文档已移动或目录尚未刷新。',true);ws.scheduleCatalog();void model.refresh()
  }
  return <div className="directory-row">
    <button type="button" className="directory-entry" data-kind={child.kind} onClick={open} title={child.name}>
      {child.kind==='folder'?<Folder size={19}/>:<FileText size={19}/>}<span>{child.name}</span>
    </button>
    <NoteSlot model={model} after={child.id} label={'编辑「'+child.name+'」之后的说明'} last={tail} editable={editable} value={text}/>
  </div>
})
function DirectoryLeavePrompt(){
  const dlg=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{const d=dlg.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close()}},[])
  return <dialog className="directory-leave-dialog" ref={dlg} aria-labelledby="directory-leave-title"
    aria-describedby="directory-leave-detail" onCancel={e=>{e.preventDefault();ws.chooseFolderLeave(false)}}
    onClick={e=>{if(e.target!==e.currentTarget)return;const r=e.currentTarget.getBoundingClientRect()
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)ws.chooseFolderLeave(false)}}>
    <h2 id="directory-leave-title">保存目录说明后离开？</h2>
    <p id="directory-leave-detail">修改仅保留在当前标签页。选择保存后，才会写入目录的 Markdown 文件。</p>
    <div><button type="button" autoFocus onClick={()=>ws.chooseFolderLeave(false)}>留在此页</button>
      <button className="primary" type="button" onClick={()=>ws.chooseFolderLeave(true)}>保存并继续</button></div>
  </dialog>
}
export default function DirectoryPage({model,full,percent}:{model:DirectoryBuffer;full:boolean;percent:number|null}){
  const {data}=model
  const level=ws.directoryHeading,Heading=('h'+level) as 'h1'|'h2'|'h3'|'h4'|'h5'|'h6'
  const title=useRef<HTMLHeadingElement>(null)
  const [confirm,setConfirm]=useState(false)
  useEffect(()=>setConfirm(false),[model.error])
  useEffect(()=>{title.current?.focus({preventScroll:true});setConfirm(false)},[data.folderId])
  const more=useRef<HTMLButtonElement>(null),[limit,setLimit]=useState(80)
  useEffect(()=>{
    const button=more.current
    if(!button||typeof IntersectionObserver==='undefined')return
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting))setLimit(n=>n+80)
    },{root:button.closest('.directory-page'),rootMargin:'220px'})
    observer.observe(button);return ()=>observer.disconnect()
  },[limit,data.children.length])
  function copyNotes(){
    void copyValue(model.recoveryText(),{success:'已复制目录说明和条目名称'})
  }
  const vars={'--directory-width':full?'100%':percent===null?'min(100%, 960px)':percent+'%'} as CSSProperties
  return <section className="directory-page" aria-label="目录页" style={vars}>
    <article>
      <Heading ref={title} tabIndex={-1} className="directory-title" data-heading={level}>{data.title}</Heading>
      {data.notice&&<p className="directory-notice" role="status">{data.notice}</p>}
      {model.error&&<div className="directory-feedback" role="alert"><span>{model.error}</span>
        <button type="button" disabled={model.loading||model.saving} onClick={()=>void model.refresh()}><RefreshCcw size={14}/>重新核对</button>
        {model.dirty&&<button type="button" onClick={copyNotes}><Copy size={14}/>复制当前内容</button>}
        {model.dirty&&!model.saving&&<button type="button" onClick={()=>{if(confirm){model.useDisk();setConfirm(false)}else setConfirm(true)}}>{confirm?'确认放弃本页未保存的修改':'放弃本页修改'}</button>}
      </div>}
      <NoteSlot model={model} after={null} label="编辑目录开头的说明" last={!data.children.length} value={model.text.get(null)??''} editable={model.writable}/>
      {data.children.slice(0,limit).map((child,i)=><DirectoryRow key={child.id} child={child} model={model}
        tail={i===data.children.length-1} editable={model.writable} text={model.text.get(child.id)??''}/>)}
      {limit<data.children.length&&<button type="button" ref={more} className="directory-more" onClick={()=>setLimit(n=>n+80)}>
        显示更多条目（{limit} / {data.children.length}）
      </button>}
      {!data.children.length&&<p className="directory-empty">此目录还没有子目录或 Markdown 文档。</p>}
    </article>
    {ws.folderLeavePrompt&&<DirectoryLeavePrompt/>}
    {(model.dirty||model.saving)&&<div className="directory-save" role="status"><span>{model.saving?'正在保存…':'目录说明尚未保存'}</span>
      <button type="button" disabled={!model.writable||model.saving||model.composing} onClick={()=>void model.save()}><Save size={15}/>保存说明</button></div>}
  </section>
}
