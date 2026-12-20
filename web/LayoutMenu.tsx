import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { BookOpen, Check, Clipboard, Copy, Ellipsis, FileText, Images, Keyboard, List, Maximize2, Settings2, X } from 'lucide-react'
import type { BufferDoc } from './workspace'
import { workspace as ws } from './workspace'
import { DocumentShareItem } from './lanControls'
import { DocumentInfo, Shortcuts } from './Dialogs'

type Props = { doc?: BufferDoc; full: boolean; outline: boolean; reading: boolean; toggleFull:()=>void; toggleOutline:()=>void; toggleReading:()=>void }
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
export function LayoutMenu({doc,full,outline,reading,toggleFull,toggleOutline,toggleReading}:Props) {
  const id=useId()
  const [placement,setPlacement]=useState<Placement>()
  const [panel,setPanel]=useState<'shortcuts'|'info'>()
  const trigger=useRef<HTMLButtonElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const host=useRef<HTMLDivElement>(null)
  const firstFocus=useRef<'first'|'last'>('first')
  const open=!!placement
  const dismiss=()=>setPlacement(undefined)
  const restore=()=>{dismiss();trigger.current?.focus()}
  const run=(action:()=>void)=>{restore();action()}
  const reveal=(focus:'first'|'last'='first')=>{
    if(!trigger.current)return
    firstFocus.current=focus
    setPlacement(place(trigger.current))
  }
  useLayoutEffect(()=>{
    if(!open)return
    const items=enabled(list.current)
    items[firstFocus.current==='last'?items.length-1:0]?.focus({preventScroll:true})
  },[open])
  // Placement can finish changing after a keyboard action or a visualViewport
  // resize. Keep the active item visible without moving focus out of the editor.
  useLayoutEffect(()=>{
    if(placement)showMenuItem(list.current,document.activeElement)
  },[placement])
  useEffect(()=>{
    if(!open)return
    const update=(event?:Event)=>{
      if(event?.type==='scroll'&&event.target instanceof Node&&list.current?.contains(event.target))return
      if(trigger.current)setPlacement(place(trigger.current))
    }
    const outside=(e:PointerEvent)=>{if(!host.current?.contains(e.target as Node))dismiss()}
    const blur=()=>{if(document.activeElement?.tagName==='IFRAME')dismiss()}
    const viewport=window.visualViewport
    document.addEventListener('pointerdown',outside,true)
    window.addEventListener('blur',blur)
    window.addEventListener('resize',update)
    document.addEventListener('scroll',update,true)
    viewport?.addEventListener('resize',update)
    viewport?.addEventListener('scroll',update)
    return ()=>{
      document.removeEventListener('pointerdown',outside,true)
      window.removeEventListener('blur',blur)
      window.removeEventListener('resize',update)
      document.removeEventListener('scroll',update,true)
      viewport?.removeEventListener('resize',update)
      viewport?.removeEventListener('scroll',update)
    }
  },[open])
  useEffect(()=>{dismiss();setPanel(undefined)},[doc?.id])
  const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);ws.notify('已复制')}catch{ws.notify('无法访问剪贴板，请检查浏览器权限。',true)}}
  const style:CSSProperties|undefined=placement?{
    left:placement.left,width:placement.width,top:placement.edge,maxHeight:placement.maxHeight,transform:placement.above?'translateY(-100%)':undefined,
  }:undefined
  return <div className="more-wrap" ref={host}>
    <button ref={trigger} aria-label="更多" title="更多" data-dialog-return="more" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open?id:undefined} className="icon" onClick={()=>open?restore():reveal()} onKeyDown={e=>{
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();reveal(e.key==='ArrowUp'?'last':'first')}
        if(e.key==='Escape'&&open){e.preventDefault();restore()}
      }}><Ellipsis /></button>
    {open && <div id={id} className="layout-menu" style={style} role="menu" aria-label="文档操作" ref={list} onBlur={e=>{
      if(e.relatedTarget&&!host.current?.contains(e.relatedTarget as Node))dismiss()
    }} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();restore();return}
      if(e.key==='Tab'){restore();return}
      const buttons=enabled(list.current)
      const idx=buttons.indexOf(document.activeElement as HTMLButtonElement)
      if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
        e.preventDefault()
        const n=e.key==='Home'?0:e.key==='End'?buttons.length-1:(idx+(e.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length
        buttons[n]?.focus({preventScroll:true})
        showMenuItem(list.current,buttons[n])
      }
    }}>
      {doc && <>
        <div role="group" aria-label="视图">
          <div className="menu-caption" aria-hidden="true">视图</div>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={reading} onClick={()=>run(toggleReading)}><BookOpen/>阅读模式{reading&&<Check className="end"/>}</button>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={full} onClick={()=>run(toggleFull)}><Maximize2/>全宽显示{full&&<Check className="end"/>}</button>
          <button tabIndex={-1} role="menuitemcheckbox" aria-checked={outline} onClick={()=>run(toggleOutline)}><List/>文档大纲{outline&&<Check className="end"/>}</button>
        </div>
        <hr role="separator"/>
        <div role="group" aria-label="文档">
          <div className="menu-caption" aria-hidden="true">文档</div>
          <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>ws.dialog('images'))}><Images/>文档图片</button>
          <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>setPanel('info'))}><FileText/>文档信息</button>
          <DocumentShareItem key={doc.id} docId={doc.id}/>
          <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>{const root=ws.catalog.roots.find(r=>r.id===doc.file.rootId);const sep=root?.path.includes('\\')?'\\':'/';void copy(root ? root.path.replace(/[\\/]+$/,'')+sep+doc.file.path.replace(/[\\/]/g,sep) : doc.label)})}><Clipboard/>复制文件路径</button>
          <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void copy(doc.text))}><Copy/>复制 Markdown 内容</button>
          <button tabIndex={-1} role="menuitem" disabled={doc.saving||!!doc.uploading||doc.composing||doc.acquiring} onClick={()=>run(()=>ws.close(doc))}><X/>关闭当前文档</button>
        </div>
        <hr role="separator"/>
      </>}
      <div role="group" aria-label="工作区">
        <div className="menu-caption" aria-hidden="true">工作区</div>
        <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>ws.dialog('settings'))}><Settings2/>设置</button>
        <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>setPanel('shortcuts'))}><Keyboard/>快捷键说明</button>
      </div>
    </div>}
    {panel==='info' && doc && <DocumentInfo doc={doc} onDismiss={()=>setPanel(undefined)} />}
    {panel==='shortcuts' && <Shortcuts onDismiss={()=>setPanel(undefined)} />}
  </div>
}
