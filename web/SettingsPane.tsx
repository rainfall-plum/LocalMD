import {documentDensityOptions,isDocumentDensity,type DocumentDensity} from '../shared/documentDensity'
import {ChoiceSelect} from './ChoiceSelect'
import type {ContentWidthMetrics,DocumentWidthPercent} from '../shared/documentWidth'
import {nestedOrderedOptions} from '../shared/listMarkerStyle'
import {DocumentWidthRange,WidthTransparencyRange} from './SettingsWidth'
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { Database, FolderOpen, MoveHorizontal, Network, PanelsTopLeft, PencilLine, SunMoon } from 'lucide-react'
import type { ThemePreference } from './theme'
import type { ToolbarMode } from './navPrefs'
import { workspace as ws, type FileReceipt } from './workspace'
import { CopyPath } from './filePaths'
import { LanSettings, useLanStatus, type LanStatus } from './lanControls'
import { editorPreferenceGroups, policyLabels, preferenceLabels, settingsCategories, type CategoryId, type PolicyId, type PreferenceId } from './settingsIndex'

import { Panel } from './Panel'
import { FileTools } from './LibraryFileActions'
import { FullSearch } from './FullSearch'
import SettingsStorage, {useLogLaunch} from './SettingsStorage'
import SettingsDirectoryIndex from './SettingsDirectoryIndex'
import {DocumentActions,useWorkspacePreferences,WorkspaceSettings,WritingSettings,type SettingsAction} from './SettingsWorkspace'

export interface WorkspacePreferences {
  theme: ThemePreference; setTheme: (theme: ThemePreference) => boolean
  fullWidth: boolean; setFullWidth: (wide: boolean) => boolean
  documentDensity:DocumentDensity; setDocumentDensity:(value:DocumentDensity)=>boolean
  documentWidthPercent:DocumentWidthPercent; setDocumentWidthPercent:(value:DocumentWidthPercent)=>boolean
  widthPreviewTransparency:number; setWidthPreviewTransparency:(value:number)=>boolean
  widthMetrics?:ContentWidthMetrics
  toolbar: ToolbarMode; setToolbar: (mode: ToolbarMode) => boolean
}
const categoryIcons = {appearance:SunMoon, width:MoveHorizontal, editor:PencilLine, documents:FolderOpen, workspace:PanelsTopLeft, storage:Database, service:Network}
const narrowQuery = '(max-width: 640px)'
function readNarrow(){return window.matchMedia(narrowQuery).matches}
function subscribeNarrow(listener:()=>void){
  const media=window.matchMedia(narrowQuery)
  media.addEventListener('change',listener)
  return ()=>media.removeEventListener('change',listener)
}
const themes = [['system','跟随系统'],['light','浅色'],['dark','深色']] as const
const addressModes = [['document','文档链接'],['workspace','工作区首页']] as const
const toolbars = [['compact','精简'],['full','完整'],['hidden','隐藏']] as const
const persistenceModes = [['draft','草稿模式'],['direct','直写模式']] as const
const saveTriggers = [['inherit','继承本机配置'],['manual','手动'],['auto','自动']] as const

function Choice<T extends string>({id,value,options,set,describedBy,groupRef,disabled}: {
  id:string; value:T; options:readonly (readonly [T,string])[]; set:(key:T,label:string)=>void
  describedBy?:string; groupRef?:Ref<HTMLDivElement>; disabled?:boolean
}) {
  return <div className="settings-options" role="radiogroup" aria-labelledby={id} aria-describedby={describedBy} ref={groupRef}>
    {options.map(([key,label])=><label className="settings-option" key={key}>
      <input id={id+'-'+key} type="radio" name={id} value={key} checked={key===value} disabled={disabled} onChange={()=>set(key,label)}/>
      <span>{label}</span>
    </label>)}
  </div>
}

const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3})
type PolicyFact = {value:ReactNode; detail?:ReactNode}
function policyFor(id:PolicyId,lan?:LanStatus): PolicyFact | undefined {
  const {policy,ui,save}=ws.session
  switch(id) {
    case 'mode': return {value:{wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}[ui.mode]}
    case 'roots': return {value:ws.catalog.roots.length?<ul className="settings-roots">{ws.catalog.roots.map(root=>
      <li className="settings-root" key={root.id}>
        <div><strong translate="no">{root.id}</strong><span className="root-access" data-offline={!root.online||undefined}>{!root.online?'离线':root.access==='edit'?'可编辑':'只读'}</span></div>
        <CopyPath path={root.path} action="复制目录路径" />
      </li>)}</ul>:'未配置监听目录'}
    case 'scan': return {value:policy.recursive?'包含子目录':'仅根目录',detail:<code translate="no">{policy.extensions.join('、')}</code>}
    case 'excludes': return {value:'文件名规则 '+number.format(policy.excludedFiles)+' 条，目录名 '+number.format(policy.excludedDirs)+' 个',detail:'不读取命中文件的正文。'}
    case 'size': return {value:<>{number.format(ui.maxFileMiB)}&nbsp;MiB</>,detail:'超限时只读打开文档节选。'}
    case 'original': return save.mode==='auto'
      ? {value:'本机默认自动保存原文件',detail:<>停笔 {number.format(save.idleMs/1000)} 秒后写入。也可按 <kbd>Ctrl&nbsp;+&nbsp;S</kbd>。</>}
      : {value:'本机默认手动保存原文件',detail:<>按 <kbd>Ctrl&nbsp;+&nbsp;S</kbd> 或点击文档的保存按钮。</>}
    case 'draft': return {value:'停笔 '+number.format(save.draftDelayMs/1000)+' 秒后保存',detail:'仅草稿模式使用此间隔，草稿不会替换原文件。直写模式另有低频恢复保护。'}
    case 'history': return {value:<>每篇 {number.format(policy.history.maxVersions)} 个版本，保留 {number.format(policy.history.maxDays)} 天</>,detail:<>总量达 {number.format(policy.history.maxTotalMiB)}&nbsp;MiB 时也会清理旧版本。每篇最新版本始终保留。</>}
    case 'access': return {value:lan?(lan.enabled?'本机可编辑，局域网只读':'仅限本机'):'状态未确认'}
    case 'config': return {value:<code translate="no">localmd.yaml</code>}
  }
}

export default function SettingsPane({preferences:p,onNavigate,modeReview}:{preferences:WorkspacePreferences;onNavigate:()=>void;modeReview?:ReactNode}) {
  const uid=useId()
  const [active,setActive]=useState<CategoryId>('appearance')
  const content=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{if(content.current)content.current.scrollTop=0},[active])
  const tabRefs=useRef<Partial<Record<CategoryId,HTMLButtonElement|null>>>({})
  const narrow=useSyncExternalStore(subscribeNarrow,readNarrow,()=>false)
  // A category switch must not restart a LAN request or discard its error or pending intent.
  const [serviceVisited,setServiceVisited]=useState(false)
  const lan=useLanStatus(serviceVisited)
  const prefs=useWorkspacePreferences(),logs=useLogLaunch()
  const [child,setChild]=useState<SettingsAction>(), returnAction=useRef<SettingsAction|undefined>(undefined)
  const folderReceipt=useRef<FileReceipt|undefined>(undefined)
  const folderNotice=folderReceipt.current && ws.notice?.receipt===folderReceipt.current ? ws.notice : undefined
  const returnButton=useRef<HTMLButtonElement>(null),opener=useRef(document.activeElement instanceof HTMLElement?document.activeElement:null)
  const busy=useRef(false),[writeBusy,setWriteBusy]=useState(false)
  const setStorageBusy=(value:boolean)=>{busy.current=value;setWriteBusy(value)}
  const modePending=!!ws.modeReview
  const done=()=>{if(!busy.current&&!ws.modeReview)ws.dialog()}
  const select=(id:CategoryId)=>{if(busy.current||ws.modeReview)return;if(id==='service')setServiceVisited(true);setActive(id)}
  function startChild(action:SettingsAction){if(ws.modeReview)return;folderReceipt.current=undefined;returnAction.current=action;setChild(action)}

  const modeControl=useRef<HTMLDivElement>(null),modeReturn=useRef<{scroll:number}|undefined>(undefined)
  const [modeError,setModeError]=useState('')
  // The settings controller remains mounted through its explicit review. A clean switch
  // never replaces the native settings dialog; a review returns to the actual selected control.
  useLayoutEffect(()=>{
    if(modePending||modeReview||!modeReturn.current)return
    const {scroll}=modeReturn.current;modeReturn.current=undefined
    if(content.current)content.current.scrollTop=scroll
    modeControl.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus({preventScroll:true})
  })
  async function requestPersistenceMode(value:'draft'|'direct'){
    if(ws.modeReview||ws.navigationPending||value===ws.persistenceMode)return
    modeReturn.current={scroll:content.current?.scrollTop??0};setModeError('')
    const prior=ws.notice
    if(!await ws.requestMode(value)&&!ws.modeReview){
      setModeError(ws.notice!==prior&&ws.notice?.text?ws.notice.text:'保存模式尚未切换，请核对当前编辑状态后重试。')
    }
  }
  const linksRef=useRef<HTMLDivElement>(null)
  const [storageErrors,setStorageErrors]=useState<Partial<Record<PreferenceId,string>>>({})
  const [resetFocus,setResetFocus]=useState(0)

  useLayoutEffect(()=>{
    if(!resetFocus) return
    linksRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus({preventScroll:true})
  },[resetFocus])

  // Only failures are visible; successful preference writes are reflected by the controls themselves.
  const change=(key:PreferenceId,saved:boolean,label:string)=>setStorageErrors(prev=>{
    if(saved&&!prev[key])return prev
    const next={...prev}
    if(saved)delete next[key]
    else next[key]=label+'，已生效；浏览器未保存'
    return next
  })
  const resetLinks=()=>{
    change('documentLinks',ws.setDocumentLinks(null),'已恢复配置文件中的地址模式')
    setResetFocus(value=>value+1)
  }

  function preferenceRow(key:PreferenceId) {
    const item={id:key,label:preferenceLabels[key]}
    const id=uid+'-pref-'+item.id
    if(item.id==='persistenceMode') return <div className="settings-block" key={key} data-setting={key}>
      <div className="settings-row"><span className="settings-row-label" id={id}>{item.label}</span>
        <Choice id={id} value={ws.persistenceMode} options={persistenceModes} disabled={ws.navigationPending||modePending} groupRef={modeControl}
          describedBy={id+'-help'} set={value=>void requestPersistenceMode(value)}/>
      </div><p className="settings-support" id={id+'-help'}>草稿模式支持多标签，直写模式只编辑当前一篇文档。新工作区沿用此选择；已有草稿不会自动写入原文件。</p>
      {modePending&&<p className="settings-mode-progress" role="status">正在核对编辑内容和保存状态…</p>}
      {modeError&&<p className="panel-error-text" role="alert">{modeError}</p>}
    </div>
    if(item.id==='saveTrigger') return <div className="settings-block" key={key} data-setting={key}>
      <div className="settings-row"><span className="settings-row-label" id={id}>{item.label}</span>
        <Choice id={id} value={ws.saveTriggerOverride??'inherit'} options={saveTriggers}
          describedBy={id+'-help'} disabled={ws.navigationPending||modePending} set={value=>change(key,ws.setSaveTrigger(value==='inherit'?null:value),'保存时机：'+(value==='inherit'?'继承本机配置':value==='auto'?'自动':'手动'))}/>
      </div><div className="settings-support settings-save-help" id={id+'-help'}>
        <p>{ws.persistenceMode==='draft'?'编辑先存为独立草稿。':'直写原文件，不生成普通草稿。'}{ws.saveTrigger==='auto'?<>停笔 {number.format(ws.session.save.idleMs/1000)} 秒后自动写入原文件，也可按 Ctrl + S 或点击保存按钮。</>:'按 Ctrl + S 或点击保存按钮写入原文件。'}{ws.persistenceMode==='direct'&&<><br/>切换或关闭文档前须确认原文件保存成功；失败时保留当前编辑。</>}</p>
        {ws.persistenceMode==='direct'&&<p>恢复副本不表示原文件已保存；意外退出时，未确认的最后改动仍可能丢失。</p>}
      </div>
    </div>
    if(item.id==='documentDensity')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><label className="settings-row-label" htmlFor={id}>{item.label}</label>
        <span className="settings-conversion-help" id={id+'-help'}>只调整正文显示，适用于编辑、分屏预览和阅读模式，不修改 Markdown。</span></div>
      <ChoiceSelect id={id} className="settings-density-choice" label={item.label} value={p.documentDensity} options={documentDensityOptions} describedBy={id+'-help'} matchTriggerWidth
        onChange={value=>{if(isDocumentDensity(value))change(key,p.setDocumentDensity(value),item.label+'：'+documentDensityOptions.find(o=>o.value===value)!.label)}}/>
    </div>
    if(item.id==='width') return <div className="settings-row" key={item.id} data-setting={item.id}>
      <label className="settings-row-label" htmlFor={id}>{item.label}</label>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={p.fullWidth}
        onClick={()=>change(key,p.setFullWidth(!p.fullWidth),p.fullWidth?'已关闭全宽':'已开启全宽')}>
        <span className="settings-switch-track" aria-hidden="true"/>
      </button>
    </div>
    if(item.id==='documentWidthPercent') return <DocumentWidthRange key={key} id={id} p={p} change={value=>change(key,p.setDocumentWidthPercent(value),value===null?'已恢复推荐正文宽度':'正文宽度：'+value+'%')}/>
    if(item.id==='widthPreviewTransparency') return <WidthTransparencyRange key={key} id={id} value={p.widthPreviewTransparency} change={value=>change(key,p.setWidthPreviewTransparency(value),'设置背景透明度：'+value+'%')}/>
    if(item.id==='directoryHeading')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><span className="settings-row-label" id={id}>{item.label}</span>
        <span className="settings-conversion-help" id={id+'-help'}>只调整目录页标题，不改笔记中的标题。</span></div>
      <Choice id={id} describedBy={id+'-help'} value={String(ws.directoryHeading)} options={(['1','2','3','4','5','6'] as const).map(n=>[n,'H'+n] as const)}
        set={v=>change(key,ws.setDirectoryHeading(Number(v)),'目录页标题大小：H'+v)}/>
    </div>
    if(item.id==='nestedOrderedMarkers')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><span id={id} className="settings-row-label">{item.label}</span>
        <span className="settings-conversion-help" id={id+'-help'}>只改变新建子列表。已有列表及续写内容保留原编号。</span></div>
      <Choice id={id} value={ws.nestedOrderedMarkers} options={nestedOrderedOptions} describedBy={id+'-help'}
        set={(v,label)=>change(key,ws.setNestedOrderedMarkers(v),'子级有序列表编号：'+label)}/>
    </div>
    if(item.id==='autoContextPanel')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><label className="settings-row-label" htmlFor={id}>{item.label}</label>
        <span className="settings-conversion-help" id={id+'-help'}>在所见即所得中，点击正文块时显示上移、下移及属性设置。不影响块拖动。</span></div>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={ws.autoContextPanel}
        aria-describedby={id+'-help'} onClick={()=>change(key,ws.setAutoContextPanel(!ws.autoContextPanel),'块属性窗设置')}>
        <span className="settings-switch-track" aria-hidden="true"/>
      </button>
    </div>
    if(item.id==='selectionToolbar')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><label className="settings-row-label" htmlFor={id}>{item.label}</label>
        <span className="settings-conversion-help" id={id+'-help'}>选中文字时显示常用格式与转换操作。仅影响浮动工具栏。</span></div>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={ws.selectionToolbar}
        aria-describedby={id+'-help'} onClick={()=>change(key,ws.setSelectionToolbar(!ws.selectionToolbar),'选区浮动工具栏设置')}>
        <span className="settings-switch-track" aria-hidden="true"/>
      </button>
    </div>
    if(item.id==='blockEditing')return <div className="settings-row" key={key} data-setting={key}>
      <div className="settings-conversion-label"><label className="settings-row-label" htmlFor={id}>{item.label}</label>
        <span className="settings-conversion-help" id={id+'-help'}>选取整块内容后，可移动、复制或转换。此开关不会修改文档。</span></div>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={ws.blockEditing}
        aria-describedby={id+'-help'} onClick={()=>change(key,ws.setBlockEditing(!ws.blockEditing),'块状编辑设置')}>
        <span className="settings-switch-track" aria-hidden="true"/>
      </button>
    </div>
    if(item.id==='showHeadingActions') return <div className="settings-row" key={item.id} data-setting={item.id}>
      <label className="settings-row-label" htmlFor={id}>{item.label}</label>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={ws.showHeadingActions}
        onClick={()=>change(key,ws.setShowHeadingActions(!ws.showHeadingActions),'标题批量调整设置')}>
        <span className="settings-switch-track" aria-hidden="true"/>
      </button>
    </div>
    if(item.id==='markdownConversion') {
      const helpId=id+'-help'
      return <div className="settings-row" key={item.id} data-setting={item.id}>
        <div className="settings-conversion-label">
          <label className="settings-row-label" htmlFor={id}>{item.label}</label>
          <span className="settings-conversion-help" id={helpId}>只影响新打开的文档，已打开的文档需重新打开。</span>
        </div>
        <button type="button" id={id} className="settings-switch" role="switch" aria-checked={ws.allowMarkdownConversion}
          aria-describedby={helpId} onClick={()=>change(key,ws.setAllowMarkdownConversion(!ws.allowMarkdownConversion),'Markdown 格式转换设置')}>
          <span className="settings-switch-track" aria-hidden="true"/>
        </button>
      </div>
    }
    const helpId=uid+'-links-help'
    const choice=item.id==='documentLinks'
      ? <Choice id={id} value={ws.documentLinks?'document':'workspace'} options={addressModes} describedBy={helpId} groupRef={linksRef}
          set={(v,l)=>change(key,ws.setDocumentLinks(v==='document'),'浏览器地址：'+l)}/>
      : item.id==='theme'
        ? <Choice id={id} value={p.theme} options={themes} set={(v,l)=>change(key,p.setTheme(v),'主题：'+l)}/>
        : <Choice id={id} value={p.toolbar} options={toolbars} set={(v,l)=>change(key,p.setToolbar(v),'工具栏：'+l)}/>
    const row=<div className="settings-row" key={item.id} data-setting={item.id}>
      <span className="settings-row-label" id={id}>{item.label}</span>
      {choice}
    </div>
    if(item.id!=='documentLinks') return row
    return <div className="settings-block" key={item.id}>
      {row}
      <div className="settings-support">
        <span id={helpId}>文档链接可直接打开当前笔记；工作区首页不指定文档。</span>
        <button type="button" className={'settings-reset-link'+(ws.documentLinkOverride===null?' is-hidden':'')}
          tabIndex={ws.documentLinkOverride===null?-1:undefined} onClick={resetLinks}>使用配置默认值</button>
      </div>
    </div>
  }

  function onTabKey(e:KeyboardEvent<HTMLButtonElement>,index:number) {
    if(e.altKey||e.ctrlKey||e.metaKey||e.nativeEvent.isComposing)return
    const last=settingsCategories.length-1
    const next=e.key==='Home'?0:e.key==='End'?last:
      e.key===(narrow?'ArrowRight':'ArrowDown')?(index+1)%(last+1):
      e.key===(narrow?'ArrowLeft':'ArrowUp')?(index+last)%(last+1):
      narrow&&e.key==='ArrowDown'?(index+3<=last?index+3:index%3):
      narrow&&e.key==='ArrowUp'?(index>=3?index-3:index%3+3*Math.floor((last-index%3)/3)):undefined
    if(next===undefined)return
    e.preventDefault()
    const id=settingsCategories[next]!.id
    if(busy.current)return
    select(id)
    const button=tabRefs.current[id], nav=button?.parentElement
    button?.focus({preventScroll:true})
    // A shallow desktop window may scroll the rail. Reveal the tab without moving the dialog or document.
    if(button&&nav&&nav.scrollHeight>nav.clientHeight){
      const tab=button.getBoundingClientRect(), top=nav.getBoundingClientRect().top+nav.clientTop
      nav.scrollTop+=Math.min(0,tab.top-top)+Math.max(0,tab.bottom-(top+nav.clientHeight))
    }
  }

  function policyRow(id:PolicyId) {
    const fact=policyFor(id,lan.data)
    return fact&&<div className="settings-fact" key={id} data-setting={id}>
      <dt className="settings-fact-label">{policyLabels[id]}</dt>
      <dd className="settings-fact-value">{fact.value}{fact.detail&&<p className="settings-detail">{fact.detail}</p>}</dd>
    </div>
  }

  // Only one native dialog at a time. Keep this controller mounted across
  // document tools so cancel can return to the real initiating control.
  if(modeReview)return modeReview
  if(child==='search')return <FullSearch view={{}} done={()=>setChild(undefined)} onNavigate={()=>{done();onNavigate()}}/>
  if(child)return <FileTools view={{action:child}} done={()=>setChild(undefined)}
    onComplete={receipt=>{if(child==='folder'){folderReceipt.current=receipt;setChild(undefined)}else{done();onNavigate()}}}/>
  return <Panel variant="settings" lightDismiss title="设置" onDismiss={done} returnFocus={opener}
    initialFocus={returnAction.current?returnButton:undefined} widthPreviewTransparency={active==='width'?p.widthPreviewTransparency:undefined}>
  <div className="settings-surface" inert={modePending||undefined} aria-busy={modePending}>
    <div role="tablist" aria-label="设置分类" aria-orientation={narrow?'horizontal':'vertical'} className="settings-categories">
      {settingsCategories.map(({id,label},index)=>{
        const Icon=categoryIcons[id]
        return <button key={id} type="button" role="tab" id={uid+'-tab-'+id} aria-controls={uid+'-panel-'+id}
          aria-selected={active===id} tabIndex={active===id?0:-1} ref={el=>{tabRefs.current[id]=el}}
          disabled={modePending||writeBusy&&id!==active} onClick={()=>select(id)} onKeyDown={e=>onTabKey(e,index)}>
          <Icon aria-hidden="true" size={16} strokeWidth={1.65}/><span>{label}</span>
        </button>
      })}
    </div>
    {settingsCategories.map(category=>{
      const selected=category.id===active
      const storageError=category.preferences.map(key=>storageErrors[key]).filter(Boolean).join('；')
      return <div key={category.id} role="tabpanel" className="settings-content" ref={selected?content:undefined} hidden={!selected} tabIndex={selected?0:-1}
        id={uid+'-panel-'+category.id} aria-labelledby={uid+'-tab-'+category.id}>
        {selected&&<>
          <h3 className="settings-category-title">{category.label}</h3>
          {category.id==='documents'&&<>
            <DocumentActions open={startChild} returnAction={returnAction.current} returnRef={returnButton}/>
            {folderNotice&&<div className="settings-footnote" data-inline-file-receipt data-error={folderNotice.error?'':undefined}>
              <span role={folderNotice.error?'alert':'status'}>{folderNotice.text}</span>{' '}
              {folderNotice.catalogRetry&&<button className="plain" aria-disabled={folderNotice.catalogRetry==='pending'}
                onClick={e=>{if(document.activeElement===e.currentTarget)returnButton.current?.focus({preventScroll:true});ws.retryFileCatalog(folderNotice.receipt!)}}>
                {folderNotice.catalogRetry==='pending'?'正在刷新…':'重试目录'}
              </button>}
            </div>}
          </>}
          {category.id==='editor'?editorPreferenceGroups.map(({id,title,keys})=>
            <section className="settings-pref-section" key={id} aria-label={title}>
              <h4 className="settings-section-label">{title}</h4>
              {keys.map(preferenceRow)}
              {id==='writing'&&<WritingSettings state={prefs} done={done}/>}
            </section>
          ):category.id==='width'?<div className="settings-width-controls">{category.preferences.map(preferenceRow)}</div>:category.preferences.map(preferenceRow)}
          {category.id==='documents'&&<SettingsDirectoryIndex/>}
          {category.id==='workspace'&&<WorkspaceSettings state={prefs} done={done}/>}
          {category.id==='storage'&&<SettingsStorage done={done} categoryButton={()=>tabRefs.current.storage??null} setWriteBusy={setStorageBusy} logs={logs} scrollArea={content}/>}
          {'hostControl' in category&&category.hostControl==='lanAccess'&&<LanSettings state={lan}/>}
          {category.preferences.length>0&&<p className="settings-footnote" role="status" data-error={storageError?'':undefined}>
            {storageError||'界面偏好仅保存在此浏览器。'}
          </p>}
          {category.policies.length>0&&<section className="settings-policy" aria-label="本机配置（只读）">
            <h4 className="settings-policy-title">本机配置 <span>只读</span></h4>
            <dl className="settings-facts">{category.policies.map(policyRow)}</dl>
            {category.id==='service'&&<p className="settings-config-note">手动修改 <code translate="no">localmd.yaml</code> 后，请重启服务。</p>}
          </section>}
        </>}
      </div>
    })}
  </div>{modePending&&<span className="settings-mode-live" role="status">正在核对编辑内容和保存状态，请稍候。</span>}</Panel>
}
