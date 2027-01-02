import { AlignLeft, AlignVerticalSpaceAround, BookOpen, Check, CodeXml, FileCode2, LayoutList, ListTree, PenLine, ArrowLeft } from 'lucide-react'
import { documentDensityOptions, type DocumentDensity } from '../shared/documentDensity'
import type { CSSProperties, RefObject, KeyboardEventHandler, PointerEventHandler } from 'react'

/** Uses exactly the same stable preference values and order as SettingsPane. */
const densityGlyphs = {
  default:AlignLeft, notion:LayoutList, compact:ListTree, docs:FileCode2,
  relaxed:AlignVerticalSpaceAround, book:BookOpen, draft:CodeXml, kai:PenLine,
} satisfies Record<DocumentDensity, typeof AlignLeft>

type Box = Pick<DOMRectReadOnly,'left'|'top'|'right'|'bottom'|'width'|'height'>
export type DensityPlacement = {kind:'side'|'inline'; left:number; top:number; width:number; height:number}
const submenuWidth = 168, gap = 6, inset = 8
// At least one full hit region plus breathing room. Smaller viewports use the menu
// itself as a scrollable subpage rather than making a tiny, separate target.
const minimumSideHeight = 58

export function placeDensityMenu(parent:Box, anchor:Box, viewportLeft:number, naturalHeight=Infinity):DensityPlacement|undefined {
  // A parent-menu scroll may take the trigger out of view; never keep a detached
  // flyout around an invisible/clipped row. Inline navigation doesn't scroll the
  // hidden parent, and scrollIntoView is performed before an explicit open.
  if(anchor.top < parent.top || anchor.bottom > parent.bottom || parent.height <= 0) return
  const left = parent.left - gap - submenuWidth
  const room = parent.bottom - anchor.top
  return left >= viewportLeft + inset && room >= minimumSideHeight
    ? {kind:'side',left,top:anchor.top,width:submenuWidth,height:Math.min(room,naturalHeight)}
    : {kind:'inline',left:parent.left,top:parent.top,width:parent.width,height:parent.height}
}
export function sameDensityPlacement(a:DensityPlacement|undefined,b:DensityPlacement|undefined):boolean {
  return a===b || !!a&&!!b&&a.kind===b.kind&&a.left===b.left&&a.top===b.top&&a.width===b.width&&a.height===b.height
}
// Read the intrinsic group, not the clipped scrolling menu or duplicated row
// constants. This also works after switching between side/inline layouts.
export function densityNaturalHeight(menu:HTMLDivElement):number|undefined {
  const group=menu.querySelector<HTMLElement>(':scope > [role=group]')
  if(!group)return
  const styles=getComputedStyle(menu)
  const chrome=[styles.paddingTop,styles.paddingBottom,styles.borderTopWidth,styles.borderBottomWidth]
    .reduce((sum,value)=>sum+Number.parseFloat(value),0)
  const height=group.getBoundingClientRect().height+chrome
  return Number.isFinite(height)&&height>0?height:undefined
}
export function densityStyle(placement:DensityPlacement):CSSProperties {
  return {left:placement.left,top:placement.top,width:placement.width,height:placement.kind==='inline'?placement.height:undefined,maxHeight:placement.height}
}

type Props = {
  id:string
  value:DocumentDensity
  placement:DensityPlacement
  menuRef:RefObject<HTMLDivElement|null>
  onSelect:(value:DocumentDensity)=>void
  onBack:()=>void
  onKeyDown:KeyboardEventHandler<HTMLDivElement>
  onPointerEnter:PointerEventHandler<HTMLDivElement>
  onPointerLeave:PointerEventHandler<HTMLDivElement>
}

export function DocumentDensityMenu({id,value,placement,menuRef,onSelect,onBack,onKeyDown,onPointerEnter,onPointerLeave}:Props) {
  return <div id={id} aria-label="正文排版" className="layout-menu density-menu" role="menu"
    data-placement={placement.kind} ref={menuRef} style={densityStyle(placement)}
    onKeyDown={onKeyDown} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
    {placement.kind==='inline'&&<>
      <button type="button" tabIndex={-1} role="menuitem" onClick={onBack}><ArrowLeft/>返回文档操作</button>
      <hr role="separator"/>
    </>}
    <div role="group" aria-label="排版模式">
      {documentDensityOptions.map(({value:option,label})=>{
        const Glyph=densityGlyphs[option], selected=option===value
        return <button key={option} type="button" tabIndex={-1} role="menuitemradio" aria-checked={selected}
          className="density-option" data-document-density={option} title={label} onClick={()=>onSelect(option)}>
          <Glyph className="density-glyph" aria-hidden="true" strokeWidth={1.8}/><span>{label}</span>
          {selected&&<Check className="end" aria-hidden="true"/>}
        </button>
      })}
    </div>
  </div>
}
