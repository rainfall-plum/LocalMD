import { useId, useSyncExternalStore } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, message } from './api'
import { workspace as ws } from './workspace'
import { DirectoryIndexMaintenance, splitIndexFailures } from './directoryIndexMaintenance'

const maintenance=new DirectoryIndexMaintenance(
  ()=>api<unknown>('/library/directory-indexes/update','POST'),
  ()=>ws.refresh(),
  message,
  busy=>ws.setDirectoryMaintenanceBusy(busy),
)
const n=new Intl.NumberFormat('zh-CN')
export default function SettingsDirectoryIndex(){
  const id=useId(),state=useSyncExternalStore(maintenance.subscribe,maintenance.snapshot,maintenance.snapshot)
  const catalog='catalog' in state?state.catalog:undefined
  const busy=state.kind==='running'||catalog==='refreshing'
  const generating=ws.generatingDirectory()
  const retry=state.kind==='unconfirmed'||state.kind==='result'&&!state.result.complete
  const result=state.kind==='result'?state.result:undefined
  const problems=result?splitIndexFailures(result):undefined
  return <section className="settings-index-maintenance" aria-labelledby={id+'-title'}>
    <div className="settings-row">
      <span id={id+'-title'} className="settings-row-label">目录索引</span>
      <div className="settings-row-tools">
        <button type="button" aria-disabled={busy||generating||undefined} aria-describedby={id+'-help'}
          onClick={()=>{if(!busy&&!ws.generatingDirectory())void maintenance.run()}}>
          <RefreshCw aria-hidden="true" size={16}/>{state.kind==='running'?'正在更新…':catalog==='refreshing'?'正在刷新…':generating?'正在生成…':retry?'重试更新':'更新目录索引'}
        </button>
      </div>
    </div>
    <p className="settings-detail" id={id+'-help'}>先更新子目录，再更新父目录，并补齐新子目录的索引。<br/>未生成索引的独立目录不会创建文件；同名或已被外部修改的文件不会覆盖。</p>
    {state.kind==='running'&&<p className="settings-footnote" role="status">正在更新目录索引，可切换其他设置。</p>}
    {state.kind==='unconfirmed'&&<p role="alert" className="settings-footnote" data-error="">更新结果未确认：{state.message}。部分目录可能已经更新，核对后可重试。</p>}
    {result&&problems&&<>
      <p className="settings-footnote settings-index-summary" role={result.complete?'status':'alert'} data-error={!result.complete?'':undefined}>
        {result.complete?(result.createdCount+result.updatedCount+result.skippedCount?'更新完成':'没有需要更新的已管理目录索引'):'部分目录未完成更新'}：<span>新增 {n.format(result.createdCount)}，</span><span>更新 {n.format(result.updatedCount)}，</span><span>跳过 {n.format(result.skippedCount)}，</span><span>冲突 {n.format(problems.conflicts)}，</span><span>失败 {n.format(problems.failed)}。</span>
      </p>
      {result.failures.length>0&&<details className="settings-index-failures">
        <summary>查看未完成目录（{n.format(result.failedCount)}）</summary>
        {result.failuresTruncated&&<p className="settings-detail">仅显示前 {n.format(result.failures.length)} 项问题，统计包含全部目录。</p>}
        <ul>{result.failures.map((failure,i)=><li key={i}>
          <strong translate="no">{failure.root}{failure.path?'/'+failure.path:''}</strong>
          <span>{failure.message||failure.code}</span>
        </li>)}</ul>
      </details>}
    </>}
    {catalog==='refreshing'&&<p className="settings-detail" role="status">正在刷新目录显示…</p>}
    {catalog==='failed'&&<p className="settings-footnote" data-error="" role="alert">{state.kind==='unconfirmed'?'更新结果仍未确认，目录显示也尚未刷新。':'更新结果已确认，但目录显示尚未刷新。'}{' '}
      <button type="button" className="plain" onClick={()=>void maintenance.retryCatalog()}>重试刷新目录</button>
    </p>}
  </section>
}
