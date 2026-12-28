import { AlignCenter, AlignLeft, AlignRight, ArrowLeft, ArrowRight, ChevronRight, FilePlus2, FolderPlus, ListTree, Search } from 'lucide-react'
import { useState, type ReactNode, type RefObject } from 'react'
import { workspace as ws } from './workspace'
import { ChoiceSelect } from './ChoiceSelect'
import { asBool, readPref, tryWritePref } from './navPrefs'
import { startup } from './libraryState'

export type SettingsAction = 'create' | 'folder' | 'search'
const alignments=[{value:'left',label:'左对齐',Icon:AlignLeft},{value:'center',label:'居中',Icon:AlignCenter},{value:'right',label:'右对齐',Icon:AlignRight}]
export function useWorkspacePreferences(){
  const [start,setStart]=useState(startup)
  const [highlight,setHighlight]=useState(()=>readPref('highlightLine',false,asBool))
  const [align,setAlign]=useState(()=>readPref<string>('imageAlign','left',v=>alignments.some(a=>a.value===v)))
  const [errors,setErrors]=useState<Partial<Record<'startup'|'highlightLine'|'imageAlign',string>>>({})
  function persist(key:'startup'|'highlightLine'|'imageAlign',value:string|boolean,apply:()=>void){
    const saved=tryWritePref(key,value)
    setErrors(old=>{const n={...old};if(saved)delete n[key];else n[key]='浏览器未保存，请检查浏览器的存储权限。';return n})
    if(saved)apply()
  }
  return {start,highlight,align,errors,updateStart:(v:string)=>persist('startup',v,()=>{setStart(v);ws.rememberSession()}),
    updateHighlight:()=>persist('highlightLine',!highlight,()=>{setHighlight(!highlight);window.dispatchEvent(new Event('localmd:writing'))}),
    updateAlign:(v:string)=>persist('imageAlign',v,()=>{setAlign(v);window.dispatchEvent(new Event('localmd:writing'))})}
}
function Row({label,children}:{label:string;children:ReactNode}){
  return <div className="settings-row"><span className="settings-row-label">{label}</span><div className="settings-row-tools">{children}</div></div>
}
function Shortcuts({title,children}:{title:string;children:ReactNode}){
  return <section className="settings-shortcuts" aria-label={title}><h4 className="settings-section-label">{title}</h4>
    <div className="settings-doc-actions" role="group" aria-label={title}>{children}</div></section>
}
export function WorkspaceSettings({state,done}:{state:ReturnType<typeof useWorkspacePreferences>;done:()=>void}){
  const start=state.start
  const options=[
    ...(start.startsWith('doc:')&&start!=='doc:'+ws.active?.id?[{value:start,label:'指定文档 · '+(ws.catalog.docs.find(d=>d.docId===start.slice(4))?.path??'暂不可用')}]:[]),
    ...(ws.active?[{value:'doc:'+ws.active.id,label:'打开当前文档 · '+ws.active.file.path}]:[]),
    {value:'latest',label:'打开最近修改的文档'},{value:'resume',label:'恢复上次工作区'},{value:'blank',label:'空白工作区'}
  ]
  return <>
    <Row label="启动时"><ChoiceSelect label="启动时" className="lh-startup-choice" matchTriggerWidth value={start} options={options} onChange={state.updateStart}/></Row>
    {state.errors.startup&&<p role="alert" className="panel-error-text">{state.errors.startup}</p>}
    <Shortcuts title="工作区操作">
      <button type="button" disabled={!ws.back.length} onClick={()=>{done();void ws.travel(-1)}}><ArrowLeft aria-hidden="true"/>后退</button>
      <button type="button" disabled={!ws.forward.length} onClick={()=>{done();void ws.travel(1)}}>前进<ArrowRight aria-hidden="true"/></button>
      <button type="button" disabled={!ws.active?.editable||ws.active.saving||ws.active.tocInProgress} onClick={()=>{done();void ws.makeToc()}}><ListTree aria-hidden="true"/>生成或更新目录</button>
    </Shortcuts>
  </>
}
export function WritingSettings({state,done}:{state:ReturnType<typeof useWorkspacePreferences>;done:()=>void}){
  return <>
    <Row label="高亮当前段落"><button type="button" className="settings-switch" role="switch" aria-label="高亮当前段落" aria-checked={state.highlight} onClick={state.updateHighlight}><span className="settings-switch-track" aria-hidden="true"/></button></Row>
    <Row label="独立图片对齐"><div className="settings-options settings-image-align" role="radiogroup" aria-label="独立图片对齐">
      {alignments.map(({value,label,Icon})=><label className="settings-option" key={value} title={label}><input type="radio" name="settings-image-align" aria-label={label} checked={state.align===value} onChange={()=>state.updateAlign(value)}/><span><Icon aria-hidden="true" size={16}/></span></label>)}
    </div></Row>
    {(state.errors.highlightLine||state.errors.imageAlign)&&<p className="panel-error-text" role="alert">{state.errors.highlightLine||state.errors.imageAlign}</p>}
    <button type="button" className="settings-route-link" disabled={!ws.active} onClick={()=>{done();window.dispatchEvent(new Event('localmd:focus'))}}>专注写作<ChevronRight size={16}/></button>
  </>
}
export function DocumentActions({open,returnAction,returnRef}:{open:(action:SettingsAction)=>void; returnAction?:SettingsAction;returnRef:RefObject<HTMLButtonElement|null>}){
  const writable=ws.catalog.roots.some(r=>r.access==='edit')
  const actions=[{action:'create',label:'新建文档',Icon:FilePlus2},{action:'folder',label:'新建文件夹',Icon:FolderPlus},{action:'search',label:'全文搜索',Icon:Search}] as const
  return <Shortcuts title="文档操作">{actions.map(({action,label,Icon})=>
    <button type="button" key={action} ref={returnAction===action?returnRef:undefined} disabled={action!=='search'&&!writable} data-settings-action={action} onClick={()=>open(action)}><Icon aria-hidden="true"/>{label}</button>
  )}</Shortcuts>
}
