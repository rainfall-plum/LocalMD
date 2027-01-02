import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { AlignLeft, BookOpen, Check, ChevronLeft, Ellipsis, Keyboard, List, Maximize2, Settings2 } from 'lucide-react'
import { type DocumentDensity } from '../shared/documentDensity'
import type { BufferDoc } from './workspace'
import { workspace as ws } from './workspace'
import { DocumentActions } from './documentActions'
import { DocumentInfo, Shortcuts } from './Dialogs'
import { DocumentDensityMenu, densityNaturalHeight, placeDensityMenu, sameDensityPlacement, type DensityPlacement } from './DocumentDensityMenu'
import { hoverLeaveGrace, hoverMotionFresh, hoverTransitLimit, inDensityTransit } from './density-hover'
import { watchContextPointer } from './contextPointerWatch'

type Props = { doc?: BufferDoc; full: boolean; outline: boolean; reading: boolean; toggleFull:()=>void; toggleOutline:()=>void; toggleReading:()=>void;
  documentDensity:DocumentDensity; setDocumentDensity:(value:DocumentDensity)=>boolean }
type Placement={left:number; width:number; edge:number; maxHeight:number; above:boolean}
function place(anchor:HTMLElement):Placement {
  const box=anchor.getBoundingClientRect()
  const view=window.visualViewport
  const left=view?.offsetLeft ?? 0
  const top=view?.offsetTop ?? 0
  const widthAvailable=view?.width ?? document.documentElement.clientWidth
  const heightAvailable=view?.height ?? document.documentElement.clientHeight
  const inset=8,gap=6
  const width=Math.max(0,Math.min(240,widthAvailable-inset*2))
  const bottom=top+heightAvailable
  const roomBelow=bottom-inset-box.bottom-gap
  const roomAbove=box.top-gap-top-inset
  const above=roomBelow<180&&roomAbove>roomBelow
  return {
    left:Math.max(left+inset,Math.min(box.right-width,left+widthAvailable-width-inset)),
    width, above, edge:above ? Math.min(bottom-inset, Math.max(top+inset,box.top-gap)) : Math.max(top+inset,Math.min(bottom-inset,box.bottom+gap)),
    maxHeight:Math.max(0,Math.min(440,above?roomAbove:roomBelow)),
  }
}
const enabled=(el:HTMLDivElement|null)=>Array.from(el?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[])
function showMenuItem(menu:HTMLDivElement|null,item:Element|null|undefined) {
  if(!menu||!(item instanceof HTMLButtonElement)||!menu.contains(item))return
  const menuTop=menu.getBoundingClientRect().top+menu.clientTop
  const bottom=menuTop+menu.clientHeight
  const target=item.getBoundingClientRect()
  if(target.top<menuTop)menu.scrollTop+=target.top-menuTop
  else if(target.bottom>bottom)menu.scrollTop+=target.bottom-bottom
}
function moveMenuFocus(e:KeyboardEvent<HTMLDivElement>,menu:HTMLDivElement|null) {
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
  e.preventDefault()
  const buttons=enabled(menu)
  if(!buttons.length)return
  const idx=buttons.indexOf(document.activeElement as HTMLButtonElement)
  const n=e.key==='Home'?0:e.key==='End'?buttons.length-1:idx<0&&e.key==='ArrowUp'?buttons.length-1:(idx+(e.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length
  buttons[n]?.focus({preventScroll:true})
  showMenuItem(menu,buttons[n])
}

export function LayoutMenu({doc,full,outline,reading,toggleFull,toggleOutline,toggleReading,documentDensity,setDocumentDensity}:Props) {
  const id=useId(), densityId=id+'-density', densityLabel=id+'-density-label'
  const [placement,setPlacement]=useState<Placement>()
  const [density,setDensity]=useState<DensityPlacement>()
  const [panel,setPanel]=useState<'shortcuts'|'info'>()
  const trigger=useRef<HTMLButtonElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const host=useRef<HTMLDivElement>(null)
  const densityTrigger=useRef<HTMLButtonElement>(null)
  const densityList=useRef<HTMLDivElement>(null)
  const bridge=useRef<HTMLDivElement>(null)
  const firstFocus=useRef<'first'|'last'>('first')
  const densityFocus=useRef(false), returnDensityFocus=useRef(false), densityExplicit=useRef(false)
  const enterDensity=useRef(false)
  const closeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const transitListener=useRef<((e:PointerEvent)=>void)|undefined>(undefined)
  const stopFrameWatch=useRef<(()=>void)|undefined>(undefined)
  const lastHostMotion=useRef(0)
  // Pointer enter/leave can be delivered before React paints the just-opened
  // flyout. Keep the requested geometry available to that brief native event.
  const densityIntent=useRef<DensityPlacement|undefined>(undefined)
  const densityContentHeight=useRef<number|undefined>(undefined)
  const open=!!placement, densityOpen=!!density
  const transitionBusy=ws.navigationPending||!!ws.modeReview

  function cancelClose(){
    if(closeTimer.current!==undefined){clearTimeout(closeTimer.current);closeTimer.current=undefined}
    if(transitListener.current){document.removeEventListener('pointermove',transitListener.current,true);transitListener.current=undefined}
  }
  function releaseFrameWatch(){stopFrameWatch.current?.();stopFrameWatch.current=undefined}
  function noteHostMotion(event:Pick<PointerEvent,'timeStamp'>){lastHostMotion.current=performance.timeOrigin+event.timeStamp}
  function closeDensityLayer(){
    cancelClose();releaseFrameWatch();densityFocus.current=false;enterDensity.current=false;densityExplicit.current=false;densityIntent.current=undefined;densityContentHeight.current=undefined;setDensity(undefined)
  }
  const dismiss=()=>{returnDensityFocus.current=false;closeDensityLayer();setPlacement(undefined)}
  const restore=()=>{dismiss();trigger.current?.focus()}
  const run=(action:()=>void)=>{restore();action()}
  const reveal=(focus:'first'|'last'='first')=>{
    if(!trigger.current||transitionBusy)return
    firstFocus.current=focus
    setPlacement(place(trigger.current))
  }

  function densityGeometry(){
    if(!list.current||!densityTrigger.current)return
    return placeDensityMenu(list.current.getBoundingClientRect(),densityTrigger.current.getBoundingClientRect(),window.visualViewport?.offsetLeft??0,densityContentHeight.current)
  }
  function revealDensity(focus:boolean) {
    if(!doc||transitionBusy||!densityTrigger.current||!list.current)return
    cancelClose()
    // Clicking or using the keyboard on a partly clipped item must make it
    // reachable. A mouse hover never scrolls the parent unexpectedly.
    if(focus)showMenuItem(list.current,densityTrigger.current)
    const next=densityGeometry()
    // Inline fallback replaces the parent; use it only for an explicit click or key.
    if(!next||!focus&&next.kind==='inline')return
    if(!densityIntent.current)enterDensity.current=true
    if(focus){densityExplicit.current=true;densityFocus.current=true;releaseFrameWatch()}
    densityIntent.current=next
    // Clicking an already-hovered trigger still moves keyboard focus into
    // the submenu; a fresh placement object ensures the layout effect runs.
    if(focus)setDensity(next);else setDensity(old=>sameDensityPlacement(old,next)?old:next)
  }
  function backToParent() {
    returnDensityFocus.current=true
    closeDensityLayer()
  }
  function withinDensity(node:EventTarget|null) {
    return node instanceof Node && (densityTrigger.current?.contains(node)||densityList.current?.contains(node)||bridge.current?.contains(node))
  }
  function leaveDensity(e:ReactPointerEvent<HTMLButtonElement|HTMLDivElement>) {
    scheduleDensityLeave(e,e.currentTarget===densityTrigger.current)
  }
  function scheduleDensityLeave(e:Pick<PointerEvent,'pointerType'|'pointerId'|'clientX'|'clientY'|'relatedTarget'>,fromTrigger:boolean) {
    const popup=densityIntent.current
    if(!popup||e.pointerType==='touch'||popup.kind==='inline')return
    if(withinDensity(e.relatedTarget)||densityList.current?.contains(document.activeElement)){cancelClose();return}
    // Native boundary and React's synthesized leave can describe the same
    // movement (particularly into the sandboxed iframe). Keep one deadline.
    if(closeTimer.current!==undefined)return
    const started=performance.now(), start={x:e.clientX,y:e.clientY},pointer=e.pointerId
    const edge={right:popup.left+popup.width,top:popup.top,bottom:popup.top+popup.height}
    let lastX=start.x,lastToward=-Infinity
    // Listen only for a pending departure from the trigger on the way to the
    // left flyout. No listener or layout measurement is done on normal hover,
    // editor mousemove, or on a closed menu.
    if(fromTrigger&&start.x>edge.right){
      const track=(move:PointerEvent)=>{
        if(move.pointerId!==pointer)return
        if(withinDensity(move.target)){cancelClose();return}
        const point={x:move.clientX,y:move.clientY}
        const towards=inDensityTransit(start,point,edge)
        if(towards&&point.x<lastX-.5)lastToward=performance.now()
        else if(!towards||point.x>lastX+2)lastToward=-Infinity
        lastX=point.x
      }
      transitListener.current=track
      document.addEventListener('pointermove',track,{capture:true,passive:true})
    }
    const expire=()=>{
      // Native entry and the transient pointermove cancel this timer. Avoid
      // using :hover as the authority: Chromium can leave the last host
      // element's hover state stale when the pointer enters an isolated iframe.
      if(densityList.current?.contains(document.activeElement)){cancelClose();return}
      const now=performance.now(), remaining=hoverTransitLimit-(now-started)
      // Only recent, valid travel toward the submenu can extend the one-shot
      // grace period, and never beyond the hard traversal deadline.
      if(remaining>0&&now-lastToward<hoverMotionFresh){
        closeTimer.current=setTimeout(expire,Math.min(hoverMotionFresh,remaining));return
      }
      closeDensityLayer()
    }
    closeTimer.current=setTimeout(expire,hoverLeaveGrace)
  }
  function closeDetachedDensity() {
    // A scrolled-away anchor cannot retain a live flyout. If the keyboard
    // was in it, close the entire menu and restore its normal top-level opener
    // so ArrowDown/Up can enter a newly opened, valid menu again.
    if(densityList.current?.contains(document.activeElement)||densityTrigger.current===document.activeElement){
      dismiss();trigger.current?.focus({preventScroll:true});return
    }
    closeDensityLayer()
  }
  function syncDensity() {
    const current=densityIntent.current
    if(!current)return
    const next=densityGeometry()
    if(!next||next.kind==='inline'&&!densityExplicit.current){closeDetachedDensity();return}
    if(!sameDensityPlacement(current,next)){
      // Resize, scroll or asynchronous parent layout changes invalidate the
      // cached pointer corridor. Close a moving hover rather than leaving a
      // stale timer aimed at an old position; explicit navigation stays usable.
      if(closeTimer.current!==undefined){closeDetachedDensity();return}
      densityIntent.current=next;setDensity(old=>old&&sameDensityPlacement(old,next)?old:old?next:undefined)
    }
  }
  function selectDensity(value:DocumentDensity) {
    run(()=>{
      if(value!==documentDensity&&!setDocumentDensity(value))ws.notify('正文排版已应用，但无法保存浏览器偏好。刷新后可能恢复原设置。',true)
    })
  }
  function densityKeys(e:KeyboardEvent<HTMLDivElement>) {
    if(['Escape','ArrowLeft','ArrowRight'].includes(e.key)){
      e.preventDefault();e.stopPropagation();backToParent();return
    }
    if(e.key==='Tab'){restore();return}
    moveMenuFocus(e,densityList.current)
  }

  useLayoutEffect(()=>{
    if(!open)return
    const items=enabled(list.current)
    items[firstFocus.current==='last'?items.length-1:0]?.focus({preventScroll:true})
  },[open])
  useLayoutEffect(()=>{if(placement)showMenuItem(list.current,document.activeElement)},[placement])
  useLayoutEffect(()=>{
    if(!open)return
    if(!densityOpen&&returnDensityFocus.current) {
      returnDensityFocus.current=false
      densityTrigger.current?.focus({preventScroll:true})
      showMenuItem(list.current,densityTrigger.current)
    }
    if(densityOpen){
      const menu=densityList.current
      // The first side render is intrinsically sized by CSS; settle the actual
      // border-box height before paint so its bridge and hover corridor agree.
      if(menu&&densityContentHeight.current===undefined)densityContentHeight.current=densityNaturalHeight(menu)
      const selected=menu?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')
      // A side flyout opened by pointer hover never steals the parent's focus.
      // If switched to inline on resize, however, the parent is visually hidden.
      const focus=densityFocus.current||density.kind==='inline'&&!menu?.contains(document.activeElement)
      if(focus){densityFocus.current=false;selected?.focus({preventScroll:true})}
      if(focus||enterDensity.current){enterDensity.current=false;showMenuItem(menu,selected)}
      // React state and popup dimensions may change with viewport / async LAN state.
      // Re-read only while the extra menu is displayed; equality avoids rerender loops.
      syncDensity()
    }
  })
  // Observe only the live two-popup layout. Parent scrolling, including moving
  // the trigger out of view, is also handled by its own scroll event.
  useEffect(()=>{
    if(!densityOpen||!list.current||!densityTrigger.current)return
    const menu=densityList.current,items=menu?.querySelector(':scope > [role=group]')
    const observer=new ResizeObserver(entries=>{
      if(!densityList.current)return
      if(entries.some(entry=>entry.target===menu||entry.target===items))densityContentHeight.current=densityNaturalHeight(densityList.current)
      syncDensity()
    })
    observer.observe(list.current);observer.observe(densityTrigger.current)
    if(menu)observer.observe(menu)
    if(items)observer.observe(items)
    return ()=>observer.disconnect()
  },[densityOpen,density?.kind])
  // The browser may not dispatch any host pointerout/leave for a direct jump
  // into its isolated editor iframe. Subscribe to the existing authenticated
  // context sampler only for a pointer-opened side submenu. Explicit keyboard
  // or click navigation never enables this watch.
  useEffect(()=>{
    if(!densityOpen||density?.kind!=='side'||densityExplicit.current)return
    const frame=document.querySelector<HTMLIFrameElement>('iframe.lmd-editor')
    if(!frame)return
    lastHostMotion.current=performance.timeOrigin+performance.now()
    const stop=watchContextPointer(frame,sample=>{
      if(!densityIntent.current||densityExplicit.current||sample.time<=lastHostMotion.current)return
      closeDensityLayer()
    })
    stopFrameWatch.current=stop
    return ()=>{if(stopFrameWatch.current===stop)stopFrameWatch.current=undefined;stop()}
  },[densityOpen,density?.kind,doc?.id])
  useEffect(()=>{
    if(!open)return
    const update=(event?:Event)=>{
      if(event?.type==='scroll'&&event.target instanceof Node&&(list.current?.contains(event.target)||densityList.current?.contains(event.target)))return
      if(trigger.current)setPlacement(place(trigger.current))
    }
    const outside=(e:PointerEvent)=>{if(!host.current?.contains(e.target as Node))dismiss()}
    const blur=()=>{if(document.activeElement?.tagName==='IFRAME')dismiss()}
    const viewport=window.visualViewport,menuHost=host.current
    // Crossing into the editor iframe can produce a native pointerout with
    // no relatedTarget, while React's synthesized leave is not reliable.
    // Capture only within the open menu host and only when its flyout exists.
    const nativeLeave=(e:PointerEvent)=>{
      if(!densityIntent.current||!withinDensity(e.target)||withinDensity(e.relatedTarget))return
      if(e.relatedTarget===null||e.relatedTarget instanceof HTMLIFrameElement){
        scheduleDensityLeave(e,!!densityTrigger.current?.contains(e.target as Node))
      }
    }
    const nativeEnter=(e:PointerEvent)=>{
      if(densityIntent.current&&withinDensity(e.target)&&!withinDensity(e.relatedTarget)){noteHostMotion(e);cancelClose()}
    }
    const hostMotion=(e:PointerEvent)=>{if(densityIntent.current&&!densityExplicit.current)noteHostMotion(e)}
    menuHost?.addEventListener('pointerout',nativeLeave,true)
    menuHost?.addEventListener('pointerover',nativeEnter,true)
    menuHost?.addEventListener('pointermove',hostMotion,{capture:true,passive:true})
    document.addEventListener('pointerdown',outside,true)
    window.addEventListener('blur',blur)
    window.addEventListener('resize',update)
    document.addEventListener('scroll',update,true)
    viewport?.addEventListener('resize',update)
    viewport?.addEventListener('scroll',update)
    return ()=>{
      cancelClose()
      menuHost?.removeEventListener('pointerout',nativeLeave,true)
      menuHost?.removeEventListener('pointerover',nativeEnter,true)
      menuHost?.removeEventListener('pointermove',hostMotion,true)
      document.removeEventListener('pointerdown',outside,true)
      window.removeEventListener('blur',blur)
      window.removeEventListener('resize',update)
      document.removeEventListener('scroll',update,true)
      viewport?.removeEventListener('resize',update)
      viewport?.removeEventListener('scroll',update)
    }
  },[open])
  useEffect(()=>{dismiss();setPanel(undefined)},[doc?.id])
  useEffect(()=>{if(transitionBusy)dismiss()},[transitionBusy])
  useEffect(()=>{const close=()=>dismiss();window.addEventListener('localmd:context-open',close);return ()=>{cancelClose();releaseFrameWatch();window.removeEventListener('localmd:context-open',close)}},[])
  const style:CSSProperties|undefined=placement?{
    left:placement.left,width:placement.width,top:placement.edge,maxHeight:placement.maxHeight,transform:placement.above?'translateY(-100%)':undefined,
  }:undefined
  return <div className="more-wrap" ref={host} onBlur={e=>{
    if(e.relatedTarget&&!host.current?.contains(e.relatedTarget as Node))dismiss()
  }}>
    <button ref={trigger} aria-label="更多" title="更多" data-dialog-return="more" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open?id:undefined} disabled={transitionBusy} className="icon" onClick={()=>open?restore():reveal()} onKeyDown={e=>{
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();reveal(e.key==='ArrowUp'?'last':'first')}
        if(e.key==='Escape'&&open){e.preventDefault();restore()}
      }}><Ellipsis /></button>
    {open && <div id={id} className="layout-menu" style={style} role="menu" aria-label="文档操作" ref={list}
      data-density-replaced={density?.kind==='inline'?'true':undefined} onScroll={densityOpen?syncDensity:undefined}
      onFocusCapture={e=>{
        // Arrow navigation to another parent item should dismiss the flyout.
        if(density?.kind==='side'&&!densityTrigger.current?.contains(e.target)){
          closeDensityLayer()
        }
      }} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(densityOpen)backToParent();else restore();return}
      if(e.key==='Tab'){restore();return}
      moveMenuFocus(e,list.current)
    }}>
      {doc && <>
        <div role="group" aria-label="视图">
          <div className="menu-caption" aria-hidden="true">视图</div>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={reading} onClick={()=>run(toggleReading)}><BookOpen/>阅读模式{reading&&<Check className="end"/>}</button>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={full} onClick={()=>run(toggleFull)}><Maximize2/>全宽显示{full&&<Check className="end"/>}</button>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={outline} onClick={()=>run(toggleOutline)}><List/>文档大纲{outline&&<Check className="end"/>}</button>
        </div>
        <hr role="separator"/>
        <div role="group" aria-label="外观">
          <div className="menu-caption" aria-hidden="true">外观</div>
          <button id={densityLabel} ref={densityTrigger} type="button" tabIndex={-1} role="menuitem"
            aria-haspopup="menu" aria-expanded={densityOpen} aria-controls={densityOpen?densityId:undefined}
            className="density-trigger" onClick={()=>revealDensity(true)}
            onPointerEnter={e=>{if(e.pointerType!=='touch')revealDensity(false)}} onPointerLeave={leaveDensity}
            onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();revealDensity(true)}}}>
            <AlignLeft aria-hidden="true"/>正文排版<ChevronLeft className="density-next" aria-hidden="true"/>
          </button>
        </div>
        <hr role="separator"/>
        <DocumentActions file={doc.file} currentLabel run={run} onPanel={type=>{if(type==='images')ws.dialog('images');else setPanel('info')}}/>
        <hr role="separator"/>
      </>}
      <div role="group" aria-label="工作区">
        <div className="menu-caption" aria-hidden="true">工作区</div>
        <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>ws.dialog('settings'))}><Settings2/>设置</button>
        <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>setPanel('shortcuts'))}><Keyboard/>快捷键说明</button>
      </div>
    </div>}
    {open&&density&&<>
      {density.kind==='side'&&<div ref={bridge} className="density-menu-bridge" aria-hidden="true"
        style={{left:density.left+density.width,top:density.top,height:density.height}} onPointerEnter={cancelClose} onPointerLeave={leaveDensity}/>}
      <DocumentDensityMenu id={densityId} value={documentDensity} menuRef={densityList} placement={density}
        onSelect={selectDensity} onBack={backToParent} onKeyDown={densityKeys} onPointerEnter={cancelClose} onPointerLeave={leaveDensity}/>
    </>}
    {panel==='info' && doc && <DocumentInfo doc={doc} onDismiss={()=>setPanel(undefined)} />}
    {panel==='shortcuts' && <Shortcuts onDismiss={()=>setPanel(undefined)} />}
  </div>
}
