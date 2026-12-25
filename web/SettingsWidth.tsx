import { useRef } from 'react'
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

const previewDetent=85,detentTolerance=3
type RangePress={id:number;x:number;y:number;dragged:boolean;released:boolean}
export function WidthTransparencyRange({id,value,change}:{id:string;value:number;change:(value:number)=>void}){
  // Only a true pointer click can snap. Native range input remains untouched
  // during the entire movement, including a drag that returns to the detent.
  // A datalist would also snap dragging on Chromium, so use a visual marker.
  const press=useRef<RangePress|null>(null)
  const ratio=previewDetent/maxWidthPreviewTransparency
  const moved=(g:RangePress,x:number,y:number)=>Math.abs(x-g.x)>=1||Math.abs(y-g.y)>=1
  return <section className="settings-width-range" data-setting="widthPreviewTransparency">
    <div className="settings-width-range-head">
      <label className="settings-row-label" htmlFor={id}>设置背景透明度</label>
      <output htmlFor={id} className="settings-width-value">{value}%</output>
    </div>
    <div className="settings-transparency-slider">
      <input type="range" id={id} min={0} max={maxWidthPreviewTransparency} step={1} value={value}
        aria-describedby={id+'-help'} aria-valuetext={value===0?'不透明':value+'% 透明'} onChange={e=>change(e.currentTarget.valueAsNumber)}
        onPointerDown={e=>{press.current=e.isPrimary&&e.button===0?{id:e.pointerId,x:e.clientX,y:e.clientY,dragged:false,released:false}:null}}
        onPointerMove={e=>{const g=press.current;if(g?.id===e.pointerId&&!g.released&&moved(g,e.clientX,e.clientY))g.dragged=true}}
        onPointerCancel={e=>{if(press.current?.id===e.pointerId)press.current=null}}
        onKeyDown={()=>{press.current=null}}
        onPointerUp={e=>{
          const g=press.current
          if(g?.id!==e.pointerId)return
          g.dragged||=moved(g,e.clientX,e.clientY);g.released=true
          const input=e.currentTarget
          // Chrome range inputs may not synthesize a click after a touch
          // tap. Wait until its native input/change sequence has settled.
          // A new pointer press or keydown cancels this pending completion.
          requestAnimationFrame(()=>{
            if(press.current!==g)return
            press.current=null
            const v=input.valueAsNumber
            if(!g.dragged&&input.isConnected&&v!==previewDetent&&Math.abs(v-previewDetent)<=detentTolerance)change(previewDetent)
          })
        }}/>
      {/* Native Chromium's 16 px thumb travels between the inset endpoints.
          The decorative tick must not receive pointer events or focus. */}
      <span className="settings-transparency-detent" style={{left:'calc('+ratio*100+'% - '+(16*ratio-8)+'px)'}} aria-hidden="true">{previewDetent}%</span>
    </div>
    <p className="settings-detail" id={id+'-help'}>整个设置窗（含文字与控件）同步变透明，最高 95%。单击 85% 附近可吸附；拖动或使用键盘仍可逐级调整。离开此分类后恢复不透明。</p>
  </section>
}
