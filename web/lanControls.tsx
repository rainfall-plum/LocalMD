import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Network } from 'lucide-react'
import { api, message } from './api'

export type LanStatus = { enabled: boolean; address: string; localAddress: string; requestedEnabled?: boolean; error?: string }
type Resource<T> = { data?: T; busy: boolean; target?: boolean; error?: string }
// Closing/reopening a control while a PUT is pending must not read the old value.
const writes = new Map<string, Promise<unknown>>()
const channelName='localmd.owner-lan-invalidation.v1'
const senderId=Math.random().toString(36).slice(2) // tab identifier, not an authorization credential
// Notices carry no permission values. A matching notice only triggers a new
// authenticated GET. Focus and reopening still work if channels are unavailable.
function openChannel():BroadcastChannel|undefined {
  try { return typeof BroadcastChannel==='function'?new BroadcastChannel(channelName):undefined }
  catch { return undefined }
}
function notifyOpenControls(url:string){
  const channel=openChannel()
  try { channel?.postMessage({url,sender:senderId}) } catch { /* fallback: refetch on focus */ } finally { channel?.close() }
}
export function useOwnerSetting<T>(url: string, field: 'enabled'|'shared') {
  const [state,setState]=useState<Resource<T>>({busy:true})
  const revision=useRef(0)
  const needsRetry=useRef(false)
  const refresh=useCallback(async () => {
    if(!url){setState({busy:false});return}
    needsRetry.current=false
    const run=++revision.current
    setState(old=>({...old,busy:true,error:undefined}))
    try {
      await writes.get(url)?.catch(()=>{})
      const data=await api<T>(url)
      if(run===revision.current)setState({data,busy:false})
    } catch(err) {
      if(run===revision.current)setState({busy:false,error:message(err)})
    }
  },[url])
  useEffect(()=>{
    if(!url)return
    void refresh()
    const focus=()=>{if(!writes.has(url))void refresh()}
    const channel=openChannel()
    if(channel)channel.onmessage=e=>{if(e.data?.url===url&&e.data.sender!==senderId)void refresh()}
    window.addEventListener('focus',focus)
    // A rollback/poll event must not dismiss a failed click's explanation and Retry
    // button before the owner can read them. Explicit retry/focus still re-check.
    const lifecycle=()=>{if(!needsRetry.current)focus()}
    if(field==='enabled')window.addEventListener('localmd:lan-status',lifecycle)
    return ()=>{
      ++revision.current;window.removeEventListener('focus',focus)
      if(field==='enabled')window.removeEventListener('localmd:lan-status',lifecycle)
      channel?.close()
    }
  },[url,field,refresh])
  const change=async(target:boolean)=>{
    // A background GET (e.g. on window focus) must not swallow a click. The PUT sends
    // an explicit target based on what was displayed; revision rejects older GET replies.
    if(state.target!==undefined || !state.data || writes.has(url))return
    const run=++revision.current
    // Target is intent, not a permission value; retain the last confirmed data until the reply.
    setState(old=>({...old,busy:true,target,error:undefined}))
    const write=api<T>(url,'PUT',{[field]:target})
    writes.set(url,write)
    try {
      const data=await write
      if(run===revision.current)setState({data,busy:false})
    } catch(err) {
      // A lost response doesn't prove that the write failed. Require a re-read
      // before retrying the toggle, rather than guessing its current value.
      if(run===revision.current){
        needsRetry.current=true
        setState({busy:false,error:message(err)})
      }
    } finally {
      if(writes.get(url)===write)writes.delete(url)
      // An interrupted response may already have reached disk; re-read either way.
      notifyOpenControls(url)
    }
  }
  return { ...state, refresh, change }
}
export function useLanStatus(enabled=true){return useOwnerSetting<LanStatus>(enabled?'/lan/status':'','enabled')}

export function LanSettings({state}:{state:ReturnType<typeof useLanStatus>}) {
  const id=useId()
  const { data,busy,target,error,refresh,change }=state
  const heading=useRef<HTMLHeadingElement>(null)
  const retryButton=useRef<HTMLButtonElement>(null)
  const resumeRetryFocus=useRef(false)
  useLayoutEffect(()=>{
    if(busy||!resumeRetryFocus.current)return
    resumeRetryFocus.current=false
    if(document.activeElement===heading.current)retryButton.current?.focus({preventScroll:true})
  },[busy,error,data])
  function retry(from:HTMLButtonElement) {
    if(busy)return
    // Park on the section heading, not the toggle: repeating Enter must
    // not turn a read request into a write.
    if(document.activeElement===from && heading.current){
      heading.current.focus({preventScroll:true})
      resumeRetryFocus.current=document.activeElement===heading.current
    }
    void refresh()
  }
  const requested=data?.requestedEnabled??data?.enabled??false
  const locationText=data?(data.enabled?data.address:data.localAddress):''
  return <section className="settings-section settings-lan" aria-labelledby={id+'-group'}>
    <h3 ref={heading} tabIndex={-1} className="settings-section-label" id={id+'-group'} onBlur={()=>{resumeRetryFocus.current=false}}>局域网共享</h3>
    <div className="settings-row" data-setting="lanAccess">
      <label className="settings-row-label" htmlFor={id}>允许局域网访问</label>
      <div className="settings-lan-action">
        <span className="settings-lan-pending" role="status" id={id+'-progress'}>{target===undefined?'':target?'正在开启':'正在关闭'}</span>
        <button type="button" id={id} className="settings-switch" role="switch" aria-checked={requested}
          aria-describedby={id+'-desc '+id+'-progress'} aria-disabled={target!==undefined||!data} aria-busy={busy}
          onClick={()=>data&&void change(!requested)}>
          <span className="settings-switch-track" aria-hidden="true"/>
        </button>
      </div>
    </div>
    <div className="settings-lan-address" aria-live="polite">
      <span>{data?(data.enabled?'局域网地址':'本机地址'):'访问地址'}</span>
      <code translate="no">{locationText||(busy?'正在读取…':'不可用')}</code>
    </div>
    <p className="settings-lan-hint" id={id+'-desc'}>开启后，同一局域网内的设备可以只读查看已共享的文档。请仅在可信网络开启。</p>
    {(error||data?.error)&&<div className="settings-lan-error" role="alert">
      <span>{data&&requested&&!data.enabled?'已设为允许，但当前未开放。':''}{error||data?.error}</span><button type="button" ref={retryButton} onClick={e=>retry(e.currentTarget)} disabled={busy}>重新读取</button>
    </div>}
  </section>
}
export function DocumentShareItem({docId}:{docId:string}) {
  const state=useOwnerSetting<{shared:boolean}>('/lan/docs/'+encodeURIComponent(docId),'shared')
  const {data,error,busy,target}=state
  const id=useId()
  return <>
    <button type="button" tabIndex={-1} role="menuitemcheckbox" aria-label="允许局域网查看此文档"
      aria-checked={data?data.shared:'mixed'} aria-disabled={target!==undefined||(busy&&!data)} aria-busy={busy}
      aria-describedby={error?id:undefined} title={target===undefined?undefined:target?'正在开启文档共享':'正在关闭文档共享'}
      onClick={()=>{if(!data){if(!busy)void state.refresh();return}void state.change(!data.shared)}}>
      <Network aria-hidden="true"/>允许局域网查看此文档
      <span aria-hidden="true" className="lan-menu-state" data-writing={target!==undefined||undefined}>{data?(data.shared?'开启':'关闭'):error?'重试':'读取中'}</span>
    </button>
    {error&&<p role="status" className="lan-menu-note" id={id}>{error} 再点一次可重新读取。</p>}
  </>
}
