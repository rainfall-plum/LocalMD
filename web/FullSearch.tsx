import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type CompositionEvent } from 'react'
import { Search, X } from 'lucide-react'
import type { Hit } from '../src/contracts'
import { api, fullPath, message, nameOf, type Mode } from './api'
import { workspace as ws } from './workspace'
import { Panel } from './Panel'
import { ChoiceSelect } from './ChoiceSelect'
import { readPref, writePref } from './navPrefs'
import { readSearchPreferences, saveSearchPreference } from './searchPreferences'
import './fullSearch.css'

type Props = {view: {root?:string;path?:string}; done:()=>void; onNavigate:()=>void}
const filters = [['caseSensitive','区分大小写','Aa'],['whole','全词匹配','ab'],['regex','正则表达式','.*']] as const
type Response = {hits:Hit[]; skipped:number; limited:boolean}
type Result = Response & {term:string; queryKey:string}
const initial = {caseSensitive:false,whole:false,regex:false}
const resultModes = [['wysiwyg','所见即所得'],['ir','即时渲染'],['sv','分屏预览']] as const
const autoDelay = 240
function Excerpt({hit}:{hit:Hit}) {
  const at=hit.excerptOffset ?? hit.excerpt.indexOf(hit.match)
  return at<0||!hit.match?<>{hit.excerpt}</>:<>{hit.excerpt.slice(0,at)}<mark>{hit.match}</mark>{hit.excerpt.slice(at+hit.match.length)}</>
}

export function FullSearch({view,done,onNavigate}:Props) {
  const [q,setQ]=useState('')
  const [prefix,setPrefix]=useState([view.root,view.path].filter(Boolean).join('/'))
  const [options,setOptions]=useState(initial)
  const [result,setResult]=useState<Result>()
  const [phase,setPhase]=useState<'ready'|'waiting'|'busy'|'done'|'error'|'stopped'>('ready')
  const [preferences,setPreferences]=useState(readSearchPreferences)
  const {automatic,resultMode,failed:preferenceFailures}=preferences
  const [composing,setComposing]=useState(false)
  const [error,setError]=useState('')
  const [recent,setRecent]=useState(()=>readPref<string[]>('searches',[],v=>Array.isArray(v)&&v.every(x=>typeof x==='string')))
  const [choice,setChoice]=useState<string>()
  const [navigation,setNavigation]=useState<'ready'|'pending'|'failed'>('ready'),[navigationError,setNavigationError]=useState('')
  const opening=useRef(false)
  async function openHit(file:(typeof ws.catalog.docs)[number],hit:Hit){
    if(opening.current)return
    if(ws.persistenceMode==='draft'){done();onNavigate();void ws.jump(file,hit.line,hit.match,resultMode,hit.column);return}
    opening.current=true;setNavigation('pending');setNavigationError('')
    const priorNotice=ws.notice
    try{
      if(await ws.jump(file,hit.line,hit.match,resultMode,hit.column)){done();onNavigate();return}
      setNavigationError(ws.notice!==priorNotice&&ws.notice?.text?ws.notice.text:'未能打开搜索结果，请核对当前文档的保存状态后重试。')
      setNavigation('failed')
    }catch(error){setNavigationError(message(error));setNavigation('failed')}
    finally{opening.current=false}
  }
  const input=useRef<HTMLInputElement>(null), list=useRef<HTMLDivElement>(null), request=useRef<AbortController|null>(null)
  const queryKey=JSON.stringify([q,prefix,options])
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined), suppressed=useRef<string|undefined>(undefined), composingNow=useRef(false)
  const recentRef=useRef(recent)
  const runningKey=useRef<string|undefined>(undefined)
  const originId=useId(),scopeId=useId(),modeLabelId=useId()
  const dirs=useMemo(()=>[{value:'',label:'所有目录',identity:'all'}, ...ws.catalog.roots.map(r=>({value:r.id,label:r.id,identity:'root:'+r.id+':'+(r.folderId??'')})),
    ...(ws.catalog.folders??[]).map(f=>({value:f.rootId+'/'+f.path,label:f.rootId+'/'+f.path,identity:'folder:'+f.rootId+':'+(f.folderId??f.path)}))],[ws.catalog.roots,ws.catalog.folders])
  const groups=useMemo(()=>{
    const docs=new Map(ws.catalog.docs.map(f=>[f.docId,f]))
    const byId=new Map<string,{file:(typeof ws.catalog.docs)[number];hits:{hit:Hit;index:number;key:string}[]}>()
    let index=0
    for(const hit of result?.hits??[]){
      const file=docs.get(hit.docId);if(!file)continue
      let group=byId.get(hit.docId)
      if(!group){group={file,hits:[]};byId.set(hit.docId,group)}
      group.hits.push({hit,index:index++,key:hit.docId+'/'+hit.line})
    }
    // Assign roving indices in visual order, even when the service interleaves files.
    index=0
    for(const group of byId.values())for(const row of group.hits)row.index=index++
    return [...byId.values()]
  },[result,ws.catalog.docs])
  const lines=groups.reduce((n,g)=>n+g.hits.length,0)
  // A catalog update may remove an entire file's results between keystrokes.
  // Keep one tab stop by identity; its visual index is only for arrow navigation.
  const tabStop=groups.some(g=>g.hits.some(row=>row.key===choice))?choice:groups[0]?.hits[0]?.key
  const removedFocus=useRef<HTMLButtonElement|null>(null)
  const trackTabStop=useCallback((el:HTMLButtonElement|null)=>{
    if(el)return ()=>{if(el===document.activeElement)removedFocus.current=el}
  },[])
  useLayoutEffect(()=>{
    const old=removedFocus.current
    removedFocus.current=null
    const modal=input.current?.closest('dialog:modal')
    if(old && !old.isConnected && modal && (document.activeElement===document.body || document.activeElement===modal))
      input.current?.focus({preventScroll:true})
  })
  // One debounced request at most, and only while this dialog is open.
  const cancel = useCallback(() => {
    clearTimeout(timer.current);timer.current=undefined
    request.current?.abort();request.current=null;runningKey.current=undefined
  },[])
  useEffect(()=>cancel,[cancel])
  const run=useCallback(async()=>{
    if(!q.trim() || composingNow.current || runningKey.current===queryKey)return
    cancel()
    suppressed.current=undefined
    const job=new AbortController();request.current=job;runningKey.current=queryKey
    setPhase('busy');setError('')
    try{
      const response=await api<Response>('/library/search','POST',{q,prefix,...options},false,job.signal)
      if(job.signal.aborted || request.current!==job)return
      setResult({...response,term:q,queryKey});setPhase('done');setChoice(undefined)
      if(list.current)list.current.scrollTop=0
      const next=[q,...recentRef.current.filter(term=>term!==q)].slice(0,6)
      recentRef.current=next;setRecent(next);writePref('searches',next)
    }catch(e){if(!job.signal.aborted && request.current===job){setError(message(e));setPhase('error')}}
    finally{if(request.current===job){request.current=null;runningKey.current=undefined}}
  },[cancel,q,prefix,options,queryKey])
  useEffect(()=>{
    if(!automatic || composing || !q.trim() || suppressed.current===queryKey)return
    setPhase('waiting');setError('')
    timer.current=setTimeout(()=>{timer.current=undefined;void run()},autoDelay)
    return ()=>{clearTimeout(timer.current);timer.current=undefined}
  },[automatic,composing,q,queryKey,run])
  function changeCondition(){
    cancel();suppressed.current=undefined;setError('');setNavigation('ready');setNavigationError('')
    setPhase(automatic&&!composingNow.current?'waiting':result?'done':'ready')
  }
  function changeQuery(value:string){
    if(value===q)return
    changeCondition();setQ(value)
    if(!value.trim()){setResult(undefined);setPhase('ready');setChoice(undefined)}
  }
  function changeScope(value:string){
    if(value===prefix)return
    changeCondition();setPrefix(value)
    if(!q.trim())setPhase('ready')
  }
  function toggleAutomatic(){
    const next=!automatic
    cancel();suppressed.current=undefined
    const failed=saveSearchPreference('searchAsYouType',next)
    setPreferences(previous=>({...previous,automatic:next,failed}))
    setPhase(next&&q.trim()?'waiting':result?'done':'ready');setError('')
  }
  function changeResultMode(mode:Mode){
    const failed=saveSearchPreference('searchResultMode',mode)
    setPreferences(previous=>({...previous,resultMode:mode,failed}))
  }
  function beginComposition(){composingNow.current=true;cancel();suppressed.current=undefined;setComposing(true);setPhase(result?'done':'ready')}
  function finishComposition(e:CompositionEvent<HTMLInputElement>){composingNow.current=false;changeQuery(e.currentTarget.value);setComposing(false)}
  function stop(){cancel();suppressed.current=queryKey;setPhase('stopped')}
  function clear(){cancel();suppressed.current=undefined;setQ('');setResult(undefined);setPhase('ready');setError('');setChoice(undefined);input.current?.focus()}
  function focusHit(i:number){
    const row=list.current?.querySelector<HTMLButtonElement>('[data-hit="'+i+'"]')
    if(row){row.focus({preventScroll:true});row.scrollIntoView({block:'nearest'})}
  }
  function arrows(e:KeyboardEvent,i?:number){
    if(opening.current||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229||!lines||phase==='busy'||phase==='waiting'||e.altKey||e.ctrlKey||e.metaKey)return
    const fromInput=i===undefined
    if(fromInput&&(result?.queryKey!==queryKey || e.shiftKey))return
    let next:number
    if(e.key==='ArrowDown')next=fromInput?0:Math.min(i+1,lines-1)
    else if(e.key==='ArrowUp')next=fromInput?lines-1:i-1
    else if(!fromInput&&e.key==='Home')next=0
    else if(!fromInput&&e.key==='End')next=lines-1
    else return
    e.preventDefault();if(next<0)input.current?.focus();else focusHit(next)
  }
  const changed=!!result && result.queryKey!==queryKey
  const previous=result && lines>0 && (changed || phase==='busy' || phase==='waiting' || phase==='error' || phase==='stopped') ? result : undefined
  const resultSummary=result ? (lines?(result.limited?'显示前 ':'找到 ')+lines+' 行匹配 · '+groups.length+' 份文档':'没有找到匹配内容')+
    (result.skipped?' · 跳过 '+result.skipped+' 份不可读或过大的文档':'') : ''
  const summary=phase==='waiting'?'等待输入完成…':phase==='busy'?'正在搜索…':phase==='error'?error:phase==='stopped'?'搜索已停止':
    previous?'搜索条件已更改。':result?(changed?'上次搜索「'+result.term+'」：':'')+resultSummary:
      options.regex?'正则模式每行检索前 2,048 个字符。':'搜索已保存的正文、标题和代码。'
  const showRecent=phase==='ready'&&!q.trim()&&recent.length>0
  const failedPreferences=[preferenceFailures.automatic?'输入即搜':'',preferenceFailures.resultMode?'打开方式':''].filter(Boolean).join('、')
  return <Panel title="全文搜索" onDismiss={()=>{if(!opening.current)done()}} lightDismiss={navigation!=='pending'} variant="search" initialFocus={input}>
    <div className="full-search">
      <form className="full-search-form" onSubmit={e=>{e.preventDefault();if(!opening.current)void run()}}>
        <div className="full-search-box">
          <Search size={17} aria-hidden="true"/>
          <input ref={input} aria-label="搜索正文" placeholder="搜索文档内容…" maxLength={128} disabled={navigation==='pending'} value={q}
            onChange={e=>changeQuery(e.target.value)} onCompositionStart={beginComposition} onCompositionEnd={finishComposition}
            onKeyDown={e=>{if(e.key==='Enter'&&(composingNow.current||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229))e.preventDefault();else arrows(e)}}/>
          {q&&<button type="button" aria-label="清空搜索内容" title="清空搜索内容" disabled={navigation==='pending'} onClick={clear}><X size={15}/></button>}
        </div>
        {phase==='busy'?<button className="full-search-submit plain" type="button" onClick={e=>{e.preventDefault();stop()}}>停止</button>:
          <button className="full-search-submit plain" type="submit" disabled={!q.trim()||navigation==='pending'}>搜索</button>}
      </form>
      <div className="full-search-filters">
        <div className="search-scope-control">
          <label className="search-control-label" htmlFor={scopeId}>搜索范围</label>
          <ChoiceSelect id={scopeId} label="搜索范围" value={prefix} options={dirs} onChange={changeScope} disabled={navigation==='pending'} matchTriggerWidth/>
        </div>
        <div role="group" aria-label="匹配方式" className="match-filters">
          {filters.map(([key,label,icon])=><button key={key} type="button" title={label} aria-label={label} aria-pressed={options[key]}
            data-filter={key} disabled={navigation==='pending'} onClick={()=>{changeCondition();setOptions(s=>({...s,[key]:!s[key]}));if(!q.trim())setPhase('ready')}}>{icon}</button>)}
        </div>
      </div>
      <div className="full-search-preferences">
        <button type="button" className="search-automatic" aria-pressed={automatic} disabled={navigation==='pending'} onClick={toggleAutomatic} title={automatic?'输入后自动搜索；点击关闭':'按回车或搜索按钮提交；点击开启'}>
          <span className="search-switch" aria-hidden="true"/><span>输入即搜</span>
        </button>
        <div className="search-mode-control">
          <span className="search-control-label" id={modeLabelId}>打开方式</span>
          <div className="search-result-mode" role="group" aria-labelledby={modeLabelId}>
            {resultModes.map(([mode,label])=><button key={mode} type="button" aria-pressed={resultMode===mode} disabled={navigation==='pending'} onClick={()=>changeResultMode(mode)}>{label}</button>)}
          </div>
        </div>
      </div>
      <div className="search-summary">
        {navigation==='pending'&&<p role="status">正在确认当前文档保存并打开搜索结果…</p>}
        {navigation==='failed'&&<p role="alert" className="panel-error-text">{navigationError} 搜索结果已保留。</p>}
        {failedPreferences&&<p className="panel-error-text search-preference-error" role="status">{failedPreferences}：本次生效 · 浏览器未保存</p>}
        <p className={phase==='error'?'panel-error-text':undefined} role={phase==='error'?'alert':'status'}>{summary}</p>
        {previous && <p id={originId} className="search-result-origin">上次搜索「{previous.term}」：{resultSummary}</p>}
      </div>
      {showRecent&&<div className="search-history"><div><span>最近搜索</span><button type="button" onClick={()=>{writePref('searches',[]);recentRef.current=[];setRecent([])}}>清空记录</button></div>
        <ul>{recent.map(term=><li key={term}><button type="button" title={term} onClick={()=>{changeQuery(term);input.current?.focus()}}>{term}</button></li>)}</ul></div>}
      {!!lines&&<div ref={list} className="full-search-results" role="region" aria-label="正文搜索结果" aria-describedby={previous?originId:undefined} aria-busy={phase==='busy'||phase==='waiting'||navigation==='pending'}>
        {groups.map(({file,hits})=><section className="search-document" key={file.docId} aria-label={fullPath(file)}>
          <header><strong title={nameOf(file)}>{nameOf(file)}</strong><small title={fullPath(file)}>{fullPath(file).split('/').slice(0,-1).join(' / ')}</small></header>
          {hits.map(({hit,index,key})=><button type="button" key={key} data-hit={index} tabIndex={key===tabStop?0:-1}
            ref={key===tabStop?trackTabStop:undefined}
            className="library-hit search-hit" aria-label={nameOf(file)+'，第 '+hit.line+' 行，'+hit.excerpt}
            disabled={phase==='busy'||phase==='waiting'} aria-disabled={navigation==='pending'||undefined} onFocus={()=>setChoice(key)} onKeyDown={e=>arrows(e,index)}
            onClick={()=>void openHit(file,hit)}>
            <span><Excerpt hit={hit}/></span><small title={'第 '+hit.line+' 行'}>L{hit.line}</small>
          </button>)}
        </section>)}
      </div>}
    </div>
  </Panel>
}
