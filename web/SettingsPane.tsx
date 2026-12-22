import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ThemePreference } from './theme'
import type { ToolbarMode } from './navPrefs'
import { workspace as ws } from './workspace'
import { CopyPath } from './filePaths'
import { LanSettings, useLanStatus, type LanStatus } from './lanControls'
import { policyGroups, preferenceGroups, type PolicyId } from './settingsIndex'

export interface WorkspacePreferences {
  theme: ThemePreference; setTheme: (theme: ThemePreference) => boolean
  fullWidth: boolean; setFullWidth: (wide: boolean) => boolean
  toolbar: ToolbarMode; setToolbar: (mode: ToolbarMode) => boolean
}
export type SettingsView = 'preferences' | 'local'
const themes = [['system','跟随系统'],['light','浅色'],['dark','深色']] as const
const addressModes = [['document','文档链接'],['workspace','工作区首页']] as const
const toolbars = [['compact','精简'],['full','完整'],['hidden','隐藏']] as const

function Choice<T extends string>({id,value,options,set,describedBy,groupRef}: {
  id:string; value:T; options:readonly (readonly [T,string])[]; set:(key:T,label:string)=>void
  describedBy?:string; groupRef?:Ref<HTMLDivElement>
}) {
  return <div className="settings-options" role="radiogroup" aria-labelledby={id} aria-describedby={describedBy} ref={groupRef}>
    {options.map(([key,label])=><label className="settings-option" key={key}>
      <input id={id+'-'+key} type="radio" name={id} value={key} checked={key===value} onChange={()=>set(key,label)}/>
      <span>{label}</span>
    </label>)}
  </div>
}

const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3})
type PolicyFact = {value:ReactNode; detail?:ReactNode; extra?:{label:string; value:ReactNode}}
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
      ? {value:'自动保存原文件',detail:<>停笔 {number.format(save.idleMs/1000)} 秒后写入。也可按 <kbd>Ctrl&nbsp;+&nbsp;S</kbd>。</>}
      : {value:'手动保存原文件',detail:<>按 <kbd>Ctrl&nbsp;+&nbsp;S</kbd> 或点击文档的保存按钮。</>}
    case 'draft': return {value:'停笔 '+number.format(save.draftDelayMs/1000)+' 秒后保存',detail:'草稿不会替换原文件。'}
    case 'history': return {value:<>每篇 {number.format(policy.history.maxVersions)} 个版本，保留 {number.format(policy.history.maxDays)} 天</>,detail:<>总量达 {number.format(policy.history.maxTotalMiB)}&nbsp;MiB 时也会清理旧版本。每篇最新版本始终保留。</>}
    case 'access': return {value:lan?(lan.enabled?'本机可编辑，局域网只读':'仅限本机'):'状态未确认',extra:lan?{label:lan.enabled?'局域网地址':'本机地址',value:<code translate="no">{lan.enabled?lan.address:lan.localAddress}</code>}:undefined}
    case 'config': return {value:<code translate="no">localmd.yaml</code>}
  }
}

export default function SettingsPane({preferences:p, view, onViewChange}: {
  preferences: WorkspacePreferences; view: SettingsView; onViewChange: (view: SettingsView) => void
}) {
  const uid=useId()
  const lan=useLanStatus()
  const linksRef=useRef<HTMLDivElement>(null)
  const [storageError,setStorageError]=useState('')
  const [resetFocus,setResetFocus]=useState(0)

  useLayoutEffect(()=>{
    if(!resetFocus) return
    linksRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus({preventScroll:true})
  },[resetFocus])

  // Only failures are visible; successful preference writes are reflected by the controls themselves.
  const change=(saved:boolean,label:string)=>setStorageError(saved?'':label+'，已生效；浏览器未保存')
  const resetLinks=()=>{
    change(ws.setDocumentLinks(null),'已恢复配置文件中的地址模式')
    setResetFocus(value=>value+1)
  }

  function preferenceRow(item: typeof preferenceGroups[number]['items'][number]) {
    const id=uid+'-pref-'+item.id
    if(item.id==='width') return <div className="settings-row" key={item.id} data-setting={item.id}>
      <label className="settings-row-label" htmlFor={id}>{item.label}</label>
      <button type="button" id={id} className="settings-switch" role="switch" aria-checked={p.fullWidth}
        onClick={()=>change(p.setFullWidth(!p.fullWidth),p.fullWidth?'已关闭全宽':'已开启全宽')}>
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
          aria-describedby={helpId} onClick={()=>change(ws.setAllowMarkdownConversion(!ws.allowMarkdownConversion),'Markdown 格式转换设置')}>
          <span className="settings-switch-track" aria-hidden="true"/>
        </button>
      </div>
    }
    const helpId=uid+'-links-help'
    const choice=item.id==='documentLinks'
      ? <Choice id={id} value={ws.documentLinks?'document':'workspace'} options={addressModes} describedBy={helpId} groupRef={linksRef}
          set={(v,l)=>change(ws.setDocumentLinks(v==='document'),'浏览器地址：'+l)}/>
      : item.id==='theme'
        ? <Choice id={id} value={p.theme} options={themes} set={(v,l)=>change(p.setTheme(v),'主题：'+l)}/>
        : <Choice id={id} value={p.toolbar} options={toolbars} set={(v,l)=>change(p.setToolbar(v),'工具栏：'+l)}/>
    const row=<div className="settings-row" key={item.id} data-setting={item.id}>
      <span className="settings-row-label" id={id}>{item.label}</span>
      {choice}
    </div>
    if(item.id!=='documentLinks') return row
    return <div className="settings-block" key={item.id}>
      {row}
      <div className="settings-support">
        <span id={helpId}>地址可选择是否包含当前文档。</span>
        <button type="button" className={'settings-reset-link'+(ws.documentLinkOverride===null?' is-hidden':'')}
          tabIndex={ws.documentLinkOverride===null?-1:undefined} onClick={resetLinks}>使用配置默认值</button>
      </div>
    </div>
  }

  return <div className="settings-surface">
    <div className="settings-content" inert={view==='local'}>
      {preferenceGroups.map(group=>{
        const headingId=uid+'-group-'+group.id
        return <section className="settings-section" key={group.id} aria-labelledby={headingId}>
          <h3 className="settings-section-label" id={headingId}>{group.label}</h3>
          {group.items.map(preferenceRow)}
        </section>
      })}
      <div className="settings-status-block">
        <LanSettings state={lan}/>
        <p className="settings-footnote" role="status" data-error={storageError?'':undefined}>
          {storageError||<>界面偏好只保存在此浏览器，不会写入 <code translate="no">localmd.yaml</code>。</>}
        </p>
      </div>
    </div>
    <div className="settings-footer" inert={view==='local'}>
      <button type="button" className="settings-navigation" onClick={()=>onViewChange('local')}>
        <span>本机配置 <span className="settings-badge">只读</span></span>
        <ChevronRight size={16} aria-hidden="true"/>
      </button>
    </div>
    {view==='local' && <div className="settings-content settings-policy" tabIndex={0} role="region" aria-label="本机配置详情">
      <p className="settings-config-note">这里显示当前生效的配置。局域网访问可在设置主页切换；手动修改 <code translate="no">localmd.yaml</code> 后请重启服务。</p>
      {policyGroups.map(group=>{
        const headingId=uid+'-policy-'+group.id
        return <section className="settings-fact-section" key={group.id} aria-labelledby={headingId}>
          <h3 className="settings-section-label" id={headingId}>{group.label}</h3>
          <dl className="settings-facts">
            {group.items.map(item=>{
              const fact=policyFor(item.id,lan.data)
              return fact&&<div className="settings-fact" key={item.id} data-setting={item.id}>
                <dt className="settings-fact-label">{item.label}</dt>
                <dd className="settings-fact-value">
                  {fact.value}
                  {fact.detail&&<p className="settings-detail">{fact.detail}</p>}
                  {fact.extra&&<dl className="settings-subfact"><dt>{fact.extra.label}</dt><dd>{fact.extra.value}</dd></dl>}
                </dd>
              </div>
            })}
          </dl>
        </section>
      })}
    </div>}
  </div>
}
