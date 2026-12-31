import {tableWidthKey,validWidths,type TableWidthMap} from '../src/table-widths'
import {websiteAddress} from '../shared/websiteAddress'
import {imageCopyHost,imageCopyFailed} from './image-copy'
import type {NestedOrderedMarkers} from '../shared/listMarkerStyle'
import {normalizeDocumentDensity,type DocumentDensity} from '../shared/documentDensity'
import {isContentWidthMetrics,type ContentWidthMetrics,type DocumentWidthPercent} from '../shared/documentWidth'
import { useEffect, useRef, useState } from 'react'
import { isSaveShortcut } from '../shared/saveShortcut'
import { readWritingPreferences } from '../web/navPrefs'
import type {HostHistoryState,HostHistorySnapshot,HostHistoryRequest,HostHistoryReceipt} from '../web/BufferDoc'
import './frame.css'

export type Mode = 'wysiwyg' | 'ir' | 'sv'
export type ToolbarMode = 'compact' | 'full' | 'hidden'
export interface EditorAppearance {
  resolvedTheme?: 'light' | 'dark'
  nestedOrderedMarkers?:NestedOrderedMarkers
  legacyOrderedMarkers?:NestedOrderedMarkers
  reading?: boolean
  fullWidth?: boolean
  documentDensity?:DocumentDensity
  documentWidthPercent?:DocumentWidthPercent
  onContentWidth?:(value:ContentWidthMetrics)=>void
  toolbar?: ToolbarMode
  outlineOpen?: boolean
}
export interface EditorProps extends EditorAppearance {
  loadTableWidths?:()=>Promise<TableWidthMap>
  saveTableWidths?:(key:string,widths:number[]|null,domain:string,seq:number)=>Promise<unknown>
  onCopyIntent?:()=>void
  onOutlineToggle?: (open: boolean) => void
  onSearch?: () => void
  jump?:{offset?:number;length?:number;match?:string;anchor?:string;seq:number}
  onFollow?:(href:string)=>void
  onJumpSent?:()=>void
  onExitMode?:()=>void
  onFullSearch?:()=>void
  docId: string
  value: string
  mode: Mode
  readOnly: boolean
  allowMarkdownConversion: boolean
  headingBaseline?: {rev:string;text:string}
  selectionToolbar?:boolean
  autoContextPanel?:boolean
  blockEditing?:boolean
  showHeadingActions?:boolean
  headingActionsBusy?:boolean
  // Owner-only, live BufferDoc authority. Visitors and standalone fixtures
  // retain the original read-only/ordinary change contract.
  history?:HostHistoryState & {outlineDuringRoutineCheck?:true}
  getHistorySnapshot?:()=>HostHistorySnapshot
  onHistoryChange?:(request:HostHistoryRequest,ownerAllowed:boolean)=>HostHistoryReceipt
  onHistorySync?:(domain:string,requestId:number,ownerAllowed:boolean)=>HostHistoryReceipt
  onDomainChange?:(domain:string,value:string,ownerAllowed:boolean)=>boolean
  onChange: (value: string) => void
  onSave: () => void
  onUpload: (file: File) => Promise<string>
  resolveImage: (src: string) => Promise<Blob>
  renderPlantUML: (source: string) => Promise<Blob>
  onError: (message: string) => void
  accessNote?: string
  onAccessCopy?: () => void
  takeoverOpen?: boolean
  onAccessTakeover?: () => void
  onComposing?: (active: boolean) => void
}

// Explicit protocol whitelist: no private token, branch, or disk identity.
function historySignal(value?:HostHistoryState){
  return value?{domain:value.domain,seq:value.seq,editable:value.editable,requestFloor:value.requestFloor}:undefined
}
function editorState(p:EditorProps,value?:string,snapshot?:HostHistorySnapshot){
  const history=historySignal(snapshot??p.history)
  const command=(snapshot??p.history)?.toc
  const toc=value!==undefined&&command?.next===value&&command.seq===history?.seq&&command.domain===history?.domain?command:undefined
  const image=(snapshot??p.history)?.imageReference
  const imageReference=value!==undefined&&image?.next===value&&image.seq===history?.seq&&image.domain===history?.domain?image:undefined
  return {type:'state',mode:p.mode,readOnly:p.readOnly||snapshot?.editorEditable===false,
    allowMarkdownConversion:p.allowMarkdownConversion,value,history,toc,imageReference,
    ...((snapshot??p.history)?.outlineDuringRoutineCheck?{outlineDuringRoutineCheck:true}:{})}
}

// A fresh browsing context prevents a slow response or undo stack from crossing documents.
export default function Editor(props: EditorProps) {
  return <IsolatedEditor key={props.docId} {...props} />
}

function IsolatedEditor(props: EditorProps) {
  const latest = useRef(props)
  latest.current = props
  const port = useRef<MessagePort | null>(null)
  const frameRef=useRef<HTMLIFrameElement>(null)
  const contextWatch=useRef(0)
  const last = useRef(props.value)
  const lastDomain=useRef(props.history?.domain)
  const connection=useRef(0)
  const launcher = useRef<HTMLElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  type Hold={token:string;kind:'transition'|'save';domain:string;source?:string}
  const holdRef=useRef<string|undefined>(undefined)
  const [fallbackHeld,setFallbackHeld]=useState(false)
  const checkpoint=useRef<{id:string;finish:(ok:boolean)=>void}|undefined>(undefined)

  function releaseHold(token:string){
    if(holdRef.current!==token)return
    holdRef.current=undefined
    setFallbackHeld(false)
    port.current?.postMessage({type:'releaseEditorHold',token})
  }

  useEffect(()=>{
    const listener=(event:Event)=>{
      const detail=(event as CustomEvent<{docId:string;imageReferenceBase?:string;hold?:Hold;handled:boolean;resolve:()=>void;reject:(error:Error)=>void}>).detail
      if(!detail||detail.docId!==latest.current.docId)return
      detail.handled=true
      const hold=detail.hold
      if(hold&&(holdRef.current||hold.domain!==latest.current.getHistorySnapshot?.().domain)){
        detail.reject(new Error('编辑区或编辑权限已变化，请重试。'));return
      }
      if(failed){
        // Controlled fallback textarea already updates the host synchronously.
        if(hold){holdRef.current=hold.token;setFallbackHeld(true)}
        detail.resolve();return
      }
      if(!ready||!port.current||checkpoint.current){
        detail.reject(new Error('编辑器尚未就绪，请稍后重试重命名。'));return
      }
      const id=crypto.randomUUID()
      const finish=(ok:boolean)=>{
        if(checkpoint.current?.id!==id)return
        checkpoint.current=undefined
        clearTimeout(timer)
        if(ok)detail.resolve()
        else {
          if(hold)releaseHold(hold.token)
          detail.reject(new Error('尚未确认编辑区最新内容。请完成正在输入或格式转换的内容后重试。'))
        }
      }
      const timer=window.setTimeout(()=>finish(false),4000)
      checkpoint.current={id,finish}
      if(hold)holdRef.current=hold.token
      port.current.postMessage({type:'checkpoint',id,imageReferenceBase:detail.imageReferenceBase,hold})
    }
    const release=(event:Event)=>{
      const data=(event as CustomEvent<{docId:string;token:string}>).detail
      if(data?.docId===latest.current.docId)releaseHold(data.token)
    }
    window.addEventListener('localmd:editor-checkpoint',listener)
    window.addEventListener('localmd:editor-hold-release',release)
    return ()=>{
      window.removeEventListener('localmd:editor-checkpoint',listener)
      window.removeEventListener('localmd:editor-hold-release',release)
      checkpoint.current?.finish(false)
    }
  },[ready,failed])

  useEffect(() => {
    if (ready || failed) return
    const timer = setTimeout(() => {
      latest.current.onError('编辑区响应超时，已切换到源码保护模式')
      setFailed(true)
    }, 20000)
    return () => clearTimeout(timer)
  }, [ready, failed])

  useEffect(() => {
    return () => {
      ++connection.current
      port.current?.close()
      port.current = null
    }
  }, [failed])

  useEffect(() => {
    const domainChanged=lastDomain.current!==props.history?.domain
    const value = props.value === last.current&&!domainChanged ? undefined : props.value
    last.current = props.value
    lastDomain.current=props.history?.domain
    // Even identical normalized text belongs to a fresh source authority on
    // domain change. Send the full value with that barrier.
    port.current?.postMessage(editorState(props,value))
  }, [props.mode, props.readOnly, props.allowMarkdownConversion, props.value,
    props.history?.domain,props.history?.seq,props.history?.editable,props.history?.requestFloor,props.history?.outlineDuringRoutineCheck])

  useEffect(()=>{port.current?.postMessage({type:'headingBaseline',...props.headingBaseline})},[props.headingBaseline?.rev,props.headingBaseline?.text])
  useEffect(()=>{port.current?.postMessage({type:'selectionToolbar',enabled:props.selectionToolbar!==false})},[props.selectionToolbar])
  useEffect(()=>{port.current?.postMessage({type:'autoContextPanel',enabled:props.autoContextPanel!==false})},[props.autoContextPanel])
  useEffect(()=>{port.current?.postMessage({type:'blockOptions',enabled:props.blockEditing===true})},[props.blockEditing])
  useEffect(()=>{port.current?.postMessage({type:'headingOptions',show:props.showHeadingActions!==false,busy:!!props.headingActionsBusy})},[props.showHeadingActions,props.headingActionsBusy])

  // A host dialog can restore the sandbox frame, but not its inner button.
  // Only hand focus back while this document still owns the returned frame.
  const takeoverWasOpen = useRef(false)
  useEffect(() => {
    const closed = takeoverWasOpen.current && !props.takeoverOpen
    takeoverWasOpen.current = !!props.takeoverOpen
    const frame=frameRef.current, client=port.current
    if (!closed || !props.readOnly || !props.onAccessTakeover || !frame || !client ||
        document.activeElement!==frame || !document.hasFocus() || document.querySelector('dialog[open]')) return
    // A native focus transfer into an opaque frame may finish after this message.
    // The grant expires; input or a new owner in the host revokes it immediately.
    const guard=new AbortController(), capture={capture:true,signal:guard.signal}
    const until=Date.now()+350
    function cancel() {
      if (guard.signal.aborted) return
      guard.abort(); clearTimeout(timer)
      client!.postMessage({type:'cancelTakeoverFocus'})
    }
    const timer=window.setTimeout(cancel,until-Date.now())
    document.addEventListener('pointerdown',cancel,capture)
    document.addEventListener('keydown',cancel,capture)
    document.addEventListener('focusin',e=>{if(e.target!==frame)cancel()},capture)
    document.addEventListener('visibilitychange',cancel,capture)
    window.addEventListener('blur',()=>{if(!document.hasFocus())cancel()},{signal:guard.signal})
    client.postMessage({type:'restoreTakeoverFocus',until})
    return cancel
  }, [props.takeoverOpen,props.readOnly,!!props.onAccessTakeover])

  const sentJump=useRef<number>(0)
  const initialMount=useRef(true)
  useEffect(()=>{
    if(!ready || !props.jump || sentJump.current===props.jump.seq)return
    sentJump.current=props.jump.seq
    port.current?.postMessage({type:'jump',...props.jump})
    props.onJumpSent?.()
  },[ready,props.jump])

  function writingOptions(){
    if(!latest.current.onFullSearch)return
    try{
      port.current?.postMessage({type:'writing',...readWritingPreferences()})
    }catch{}
  }
  useEffect(()=>{
    window.addEventListener('localmd:writing',writingOptions)
    return ()=>window.removeEventListener('localmd:writing',writingOptions)
  },[])
  function appearance(p: EditorProps) {
    return {type:'appearance', nestedOrderedMarkers:p.nestedOrderedMarkers, legacyOrderedMarkers:p.legacyOrderedMarkers, reading:!!p.reading, theme:p.resolvedTheme === 'dark' ? 'dark' : 'light', fullWidth:!!p.fullWidth,documentWidthPercent:p.documentWidthPercent,documentDensity:normalizeDocumentDensity(p.documentDensity),
      toolbar:p.toolbar ?? 'compact', outlineOpen:!!p.outlineOpen, canSearch:!!p.onSearch,canExitMode:!!p.onExitMode,accessNote:p.accessNote??'',canAccessCopy:!!p.onAccessCopy,canTakeover:!!p.onAccessTakeover}
  }
  useEffect(() => {
    port.current?.postMessage(appearance(latest.current))
  }, [props.nestedOrderedMarkers, props.legacyOrderedMarkers, props.resolvedTheme, props.reading, props.fullWidth, props.toolbar, props.outlineOpen, !!props.onSearch,!!props.onExitMode,props.accessNote,!!props.onAccessCopy,!!props.onAccessTakeover])

  // A typography choice is a presentation-only update, not a full mode/state
  // change (which might re-render the preview or recalculate the AST).
  useEffect(()=>{
    port.current?.postMessage({type:'appearance',documentDensityOnly:true,documentDensity:normalizeDocumentDensity(latest.current.documentDensity)})
  },[props.documentDensity])

  // Slider drags are appearance-only and coalesced per animation frame.
  // They never change document state, edit access or the undo stack.
  useEffect(()=>{
    const id=requestAnimationFrame(()=>port.current?.postMessage({type:'appearance',widthOnly:true,documentWidthPercent:latest.current.documentWidthPercent}))
    return ()=>cancelAnimationFrame(id)
  },[props.documentWidthPercent])

  // A sandbox document's clicks do not bubble to its host. While its outline
  // is open, dismiss on a real host click without eating the click or focus.
  useEffect(() => {
    if (!props.outlineOpen) return
    const active=document.activeElement
    launcher.current=active instanceof HTMLElement && active!==document.body && active.tagName!=='IFRAME' ? active : null
    const outside=(e:MouseEvent)=>{if(e.button===0)latest.current.onOutlineToggle?.(false)}
    const escape=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||e.defaultPrevented||e.isComposing||e.keyCode===229||document.querySelector('dialog[open]'))return
      e.preventDefault()
      latest.current.onOutlineToggle?.(false)
    }
    document.addEventListener('click',outside,true)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('click',outside,true);document.removeEventListener('keydown',escape)}
  },[props.outlineOpen])

  // The iframe is intentionally opaque. Send only sampled mouse positions
  // over its authenticated, current port, and only during an open menu.
  useEffect(()=>{
    const frame=frameRef.current
    if(!frame)return
    const watch=(event:Event)=>{
      const id=(event as CustomEvent<number>).detail
      if(!Number.isSafeInteger(id)||id<0)return
      contextWatch.current=id
      port.current?.postMessage({type:'contextWatch',id})
    }
    frame.addEventListener('localmd:context-watch',watch)
    return ()=>{frame.removeEventListener('localmd:context-watch',watch);contextWatch.current=0}
  },[failed])

  function connect(target: Window | null) {
    if (!target) return
    checkpoint.current?.finish(false)
    if(holdRef.current){const token=holdRef.current;releaseHold(token)}
    port.current?.close()
    port.current = null
    initialMount.current=true
    const generation=++connection.current
    const channel = new MessageChannel()
    const challenge = crypto.randomUUID()
    const client = channel.port1
    let acceptedSource:{domain:string;revision:number;seq:number}|undefined
    const imageCopy=imageCopyHost(doc=>port.current===client&&latest.current.docId===doc&&frameRef.current?.contentWindow===target&&
      document.hasFocus()&&document.activeElement===frameRef.current,()=>latest.current.onError(imageCopyFailed))
    client.onmessage = async ({data}) => {
      if(generation!==connection.current)return
      const current = latest.current
      const sendAuthority=()=>{
        const snapshot=current.getHistorySnapshot?.()
        const value=snapshot?.text??current.value
        last.current=value
        lastDomain.current=snapshot?.domain??current.history?.domain
        client.postMessage(editorState(current,value,snapshot))
      }
      if (data?.type === 'hello' && data.challenge === challenge) {
        port.current = client
        client.postMessage({type:'enableImageCopy'})
        if(current.loadTableWidths)client.postMessage({type:'tableWidthSupport'})
        writingOptions()
        client.postMessage(appearance(current))
        client.postMessage({type:'headingBaseline',...current.headingBaseline})
        client.postMessage({type:'selectionToolbar',enabled:current.selectionToolbar!==false})
        client.postMessage({type:'autoContextPanel',enabled:current.autoContextPanel!==false})
        client.postMessage({type:'blockOptions',enabled:current.blockEditing===true})
        client.postMessage({type:'headingOptions',show:current.showHeadingActions!==false,busy:!!current.headingActionsBusy})
        sendAuthority()
        if(contextWatch.current)client.postMessage({type:'contextWatch',id:contextWatch.current})
        return
      }
      if (port.current !== client) return
      if(imageCopy.command(data,current.docId))return
      switch (data?.type) {
        case 'tableWidthsLoad': {
          if(!current.loadTableWidths)return
          try{
            const widths=await current.loadTableWidths()
            if(port.current===client&&generation===connection.current)client.postMessage({type:'tableWidthsLoaded',widths})
          }catch{if(port.current===client)client.postMessage({type:'tableWidthsLoadFailed'})}
          return
        }
        case 'tableWidthsSave': {
          const {key,widths,domain,seq,id}=data
          if(!Number.isSafeInteger(id)||typeof key!=='string'||!tableWidthKey.test(key)||!(widths===null||validWidths(widths)))return
          let ok=false
          try{
            if(current.readOnly||current.reading||holdRef.current||!current.saveTableWidths)throw Error('当前文档不可调整列宽')
            // A real typing flush (or native undo) can immediately precede
            // the width intent on this FIFO port, before React echoes its new
            // seq. Accept only that exact, already acknowledged source revision.
            const witness=acceptedSource
            const actual=witness&&witness.domain===domain&&witness.revision===data.revision&&
              witness.seq===current.getHistorySnapshot?.().seq?witness.seq:seq
            await current.saveTableWidths(key,widths,domain,actual);ok=true
          }catch(e){if(port.current===client)current.onError(e instanceof Error?e.message:'表格列宽未保存')}
          if(port.current===client&&generation===connection.current)client.postMessage({type:'tableWidthsSaved',id,ok})
          return
        }
        case 'copyIntent': {
          const domain=current.getHistorySnapshot?.().domain??current.history?.domain
          if(frameRef.current?.contentWindow===target&&typeof data.domain==='string'&&data.domain===domain)
            current.onCopyIntent?.()
          return
        }
        case 'contextPointer': {
          const frame=frameRef.current,{id,x,y,buttons,time}=data
          if(contextWatch.current&&id===contextWatch.current&&frame?.contentWindow===target&&
             Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&y>=0&&x<=frame.clientWidth+1&&y<=frame.clientHeight+1&&
             Number.isInteger(buttons)&&buttons>=0&&buttons<=31&&Number.isFinite(time))
            frame.dispatchEvent(new CustomEvent('localmd:context-pointer',{detail:{watch:id,x,y,buttons,time}}))
          return
        }
        case 'contentWidth': if(isContentWidthMetrics(data))current.onContentWidth?.(data);return
        case 'outlineToggle':
          if(typeof data.open==='boolean'){
            current.onOutlineToggle?.(data.open)
            if(!data.open && data.returnToHost===true && launcher.current?.isConnected && document.activeElement?.tagName==='IFRAME')
              launcher.current.focus({preventScroll:true})
          }
          return
        case 'accessCopy': if(current.readOnly && current.accessNote) current.onAccessCopy?.(); return
        case 'accessTakeover': if(current.readOnly && current.accessNote) current.onAccessTakeover?.(); return
        case 'openWebsite': {
          // The opaque iframe cannot open windows itself. Revalidate on the
          // authenticated current channel, during the user's actual gesture.
          const url=websiteAddress(data.href)
          if(url && frameRef.current?.contentWindow===target && document.hasFocus() &&
             navigator.userActivation?.isActive)window.open(url,'_blank','noopener,noreferrer')
          return
        }
        case 'follow': if(typeof data.href==='string')current.onFollow?.(data.href);return
        case 'exitMode':current.onExitMode?.();return
        case 'fullSearch':current.onFullSearch?.();return
        case 'position':
          if(current.onFullSearch && Number.isFinite(data.ratio)){
            try {
              const value=JSON.stringify({ratio:data.ratio,caret:data.caret,offset:data.offset,mode:current.mode})
              sessionStorage.setItem('localmd.pos.'+current.docId,value)
              if(localStorage.getItem('localmd.ui.startup')==='"resume"')localStorage.setItem('localmd.lastPos.'+current.docId,value)
            }catch{}
          }
          return
        case 'search': current.onSearch?.(); return
        case 'ready':
          if(initialMount.current && current.onFullSearch && !current.jump){
            try{
              const pos=JSON.parse(sessionStorage.getItem('localmd.pos.'+current.docId)||(localStorage.getItem('localmd.ui.startup')==='"resume"'&&localStorage.getItem('localmd.lastPos.'+current.docId))||'null')
              if(pos)client.postMessage({type:'position',ratio:pos.ratio,caret:pos.mode===current.mode?pos.caret:undefined,offset:pos.mode===current.mode?pos.offset:undefined})
            }catch{}
          }
          initialMount.current=false;setReady(true);return
        case 'failed': current.onError('富文本编辑器初始化失败，已进入源码保护模式'); setFailed(true); return
        case 'error': if (typeof data.message === 'string') current.onError(data.message.slice(0, 240)); return
        case 'change':
          if(typeof data.value!=='string')return
          if(current.onDomainChange){
            // A queued message from the previous source/lease/branch may
            // arrive before React has committed the new props. The live
            // BufferDoc checks its domain and existing edit permissions.
            if(typeof data.domain==='string'&&current.onDomainChange(data.domain,data.value,!current.readOnly&&!current.reading)){
              last.current=data.value
              const h=current.getHistorySnapshot?.()
              acceptedSource=h&&Number.isSafeInteger(data.revision)?{domain:h.domain,revision:data.revision,seq:h.seq}:undefined
            }else{acceptedSource=undefined;sendAuthority()}
          }else if(!current.readOnly){
            last.current=data.value
            current.onChange(data.value)
          }
          return
        case 'historySync': {
          if(!current.onHistorySync||typeof data.domain!=='string'||!Number.isSafeInteger(data.requestId)||data.requestId<=0)return
          const reply=current.onHistorySync(data.domain,data.requestId,!current.readOnly&&!current.reading)
          if(port.current===client&&generation===connection.current)client.postMessage({type:'historyReceipt',...reply})
          return
        }
        case 'historyChange': {
          if(!current.onHistoryChange||typeof data.domain!=='string'||typeof data.before!=='string'||typeof data.next!=='string'||
            !Number.isSafeInteger(data.requestId)||data.requestId<=0)return
          const reply=current.onHistoryChange({domain:data.domain,requestId:data.requestId,before:data.before,next:data.next},
            !current.readOnly&&!current.reading)
          if(reply.accepted)last.current=reply.text
          // The host mutation is synchronous and confirmed before posting the
          // receipt. React's subsequent state is advisory, never a second edit.
          if(port.current===client&&generation===connection.current)client.postMessage({type:'historyReceipt',...reply})
          return
        }
        case 'checkpoint': {
          const pending=checkpoint.current
          if(pending&&data.id===pending.id)pending.finish(data.ok===true)
          return
        }
        case 'composing': current.onComposing?.(!!data.active); return
        case 'save': if (!current.readOnly) current.onSave(); return
        case 'resource': {
          const {id, kind, input} = data
          if (!Number.isSafeInteger(id)) return
          try {
            let result: Blob | string
            if (kind === 'upload' && !current.readOnly && input instanceof File) result = await current.onUpload(input)
            else if (kind === 'image' && typeof input === 'string' && input.length <= 4096) result = await current.resolveImage(input)
            else if (kind === 'diagram' && typeof input === 'string') result = await current.renderPlantUML(input)
            else throw new Error('资源请求不符合权限或格式要求')
            if (port.current === client) {
              if(kind==='image'&&result instanceof Blob)imageCopy.remember(id,current.docId,result)
              client.postMessage({type: 'reply', id, result})
            }
          } catch (e) {
            if (port.current === client) {
                const status=e instanceof Error&&'status' in e&&typeof e.status==='number'?e.status:undefined
                const live=latest.current,snapshot=live.getHistorySnapshot?.()
                // Preserve the distinction between a rejected image/temporary
                // storage failure and loss of authority over the document.
                const skipImage=kind==='upload'&&current.docId===live.docId&&!live.readOnly&&!holdRef.current&&
                  snapshot?.editorEditable!==false&&snapshot?.editable!==false&&
                  (!current.history||current.history.domain===snapshot?.domain)&&
                  (status!==undefined&&![401,403,404,409,410,423].includes(status)||e instanceof TypeError)
                client.postMessage({type:'reply',id,error:e instanceof Error?e.message:'读取资源失败',skipImage})
              }
          }
        }
      }
    }
    // Opaque sandbox origins cannot be addressed by URL. The channel is transferred only
    // to this iframe's exact WindowProxy and the child must echo a fresh challenge.
    target.postMessage({type: 'connect', challenge}, '*', [channel.port2])
  }
  if (failed) return <div className="lmd-fallback">
    {props.readOnly&&props.accessNote&&<div className="owner-access-bar" aria-label="文档权限"><span>{props.accessNote}</span>
      {props.onAccessCopy&&<button className="text-button" onClick={props.onAccessCopy}>复制正文</button>}
      {props.onAccessTakeover&&<button className="text-button" onClick={props.onAccessTakeover}>接管编辑</button>}</div>}
    <textarea aria-label="源码保护模式" className="lmd-source" readOnly={props.readOnly||fallbackHeld}
    value={props.value} onChange={e => {if(!holdRef.current)props.onChange(e.currentTarget.value)}}
    onCompositionStart={() => props.onComposing?.(true)}
    onCompositionEnd={e => {
      if (!props.readOnly&&!holdRef.current) props.onChange(e.currentTarget.value)
      props.onComposing?.(false)
    }}
    onKeyDown={e => {
      if (!isSaveShortcut(e.nativeEvent)) return
      e.preventDefault()
      e.stopPropagation()
      if (!props.readOnly && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) props.onSave()
    }} /></div>
  return <iframe ref={frameRef} className="lmd-editor" title="Markdown 编辑器" sandbox="allow-scripts"
    aria-busy={!ready} inert={!ready} referrerPolicy="no-referrer" src="/editor.html"
    onLoad={e => connect(e.currentTarget.contentWindow)} />
}
