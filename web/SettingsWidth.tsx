import type { WorkspacePreferences } from './SettingsPane'
import {
  actualColumnPercent,recommendedColumnPercent,recommendedDocumentWidth,minDocumentWidthPercent,maxDocumentWidthPercent,
  maxWidthPreviewTransparency,
} from '../shared/documentWidth'

// The radio-like recommended state is kept separate from the slider's value:
// a narrow pane may give 960px its effective responsive width of less than 100%.
export function DocumentWidthRange({id,p,change}:{id:string;p:WorkspacePreferences;change:(value:number|null)=>void}){
  const effective=actualColumnPercent(p.widthMetrics)
  const recommended=recommendedColumnPercent(p.widthMetrics)
  const value=p.documentWidthPercent??recommended??100
  const thumb=Math.max(minDocumentWidthPercent,Math.min(maxDocumentWidthPercent,value))
  const label=p.documentWidthPercent===null?'推荐 · '+recommendedDocumentWidth+' px 上限':p.documentWidthPercent+'%'
  return <section className="settings-width-range" data-setting="documentWidthPercent">
    <div className="settings-width-range-head">
      <label className="settings-row-label" htmlFor={id}>正文宽度</label>
      <output htmlFor={id} className="settings-width-value">{label}</output>
    </div>
    <input type="range" id={id} min={minDocumentWidthPercent} max={maxDocumentWidthPercent} step={1} value={thumb}
      disabled={p.fullWidth} aria-describedby={id+'-help'}
      aria-valuetext={p.documentWidthPercent===null?'推荐宽度'+(recommended===undefined?'':('，当前约'+recommended+'%')):p.documentWidthPercent+'%'}
      onChange={e=>change(e.currentTarget.valueAsNumber)}/>
    <div className="settings-width-effective" id={id+'-help'}>
      <span>{p.widthMetrics?('当前正文 '+p.widthMetrics.column+' px · '+effective+'%'):'打开文档即可预览实际列宽'}
        {p.fullWidth?'；关闭全宽显示后可调整正文宽度。':''}</span>
      <button type="button" className="plain settings-width-reset" disabled={p.fullWidth||p.documentWidthPercent===null} onClick={()=>change(null)}>恢复推荐</button>
    </div>
    <p className="settings-detail">按可用编辑区计算，过窄时自动保留必要边距。分屏仅调整右侧渲染预览，源码区域宽度不变。</p>
  </section>
}

export function WidthTransparencyRange({id,value,change}:{id:string;value:number;change:(value:number)=>void}){
  return <section className="settings-width-range" data-setting="widthPreviewTransparency">
    <div className="settings-width-range-head">
      <label className="settings-row-label" htmlFor={id}>设置背景透明度</label>
      <output htmlFor={id} className="settings-width-value">{value}%</output>
    </div>
    <input type="range" id={id} min={0} max={maxWidthPreviewTransparency} step={1} value={value}
      aria-describedby={id+'-help'} aria-valuetext={value===0?'不透明':value+'% 透明'} onChange={e=>change(e.currentTarget.valueAsNumber)}/>
    <p className="settings-detail" id={id+'-help'}>整个设置窗（含文字与控件）同步变透明，便于查看正文宽度，最高 95%。离开此分类后恢复不透明。</p>
  </section>
}
