import {placeProperty,propertyInlineSize} from './property-placement'
import {placeTaskStrip} from './task-strip-placement'
import {listStripGeometry} from './list-strip-geometry'

/** Context controls and their anchors live in the same opaque iframe: all
 * geometry below is in iframe viewport CSS pixels, not host coordinates. */
type Entry = {
  target: HTMLElement; area: HTMLElement; cell?: HTMLElement; caret?: Range
}
const entries = new WeakMap<HTMLElement, Entry>()
let dismissed:HTMLElement|undefined
const clip = (n:number, min:number, max:number) => Math.max(min,Math.min(n,max))
function selectionEntry(e:Entry) {
  const s = getSelection()
  if (!s?.focusNode || !s.rangeCount || !e.target.contains(s.focusNode)) return
  const el = s.focusNode instanceof Element ? s.focusNode : s.focusNode.parentElement
  const cell = el?.closest<HTMLElement>('td,th')
  if (cell && e.target.tagName === 'TABLE' && cell.closest('table') === e.target) e.cell=cell
  const range = document.createRange()
  range.setStart(s.focusNode,s.focusOffset)
  range.collapse(true)
  e.caret=range
}
type Direction='up'|'down'
function moveContext(table:HTMLElement,area:HTMLElement) {
  const s=getSelection(), focus=s?.focusNode
  const el=focus instanceof Element?focus:focus?.parentElement
  const cell=el?.closest<HTMLElement>('th,td')
  if(!s||cell?.closest('table')!==table || !cell || !area.isContentEditable)return
  const row=cell.closest('tbody > tr'), block=row ?? table
  if(!row && table.parentElement!==area)return
  return {s,cell,block,row:Boolean(row)}
}
export function bindTableMoves(panel:HTMLElement,table:HTMLElement,notify:()=>void) {
  const area=table.closest<HTMLElement>('.vditor-wysiwyg > .vditor-reset')
  if(!area)return
  // Vditor rebuilds this strip on a debounce. Resolve the *current* cell on
  // click, never use a closure over the row from the previous pointer event.
  for(const dir of ['down','up'] as const){
    const b=document.createElement('button');b.type='button';b.dataset.type=dir
    b.className='vditor-icon vditor-tooltipped vditor-tooltipped__n'
    b.innerHTML='<svg aria-hidden="true"><use href="#vditor-icon-'+dir+'"></use></svg>'
    b.dataset.lmdShortcut=dir==='up'?'Ctrl+Shift+U':'Ctrl+Shift+D'
    b.onmousedown=ev=>ev.preventDefault()
    b.onclick=()=>{
      const ctx=moveContext(table,area)
      if(!ctx)return
      const {s,cell,block}=ctx,a=s.anchorNode,f=s.focusNode,i=s.anchorOffset,j=s.focusOffset
      if(!a||!f||!block.contains(a)||!block.contains(f))return
      const neighbour=dir==='up'?block.previousElementSibling:block.nextElementSibling
      if(!neighbour || (ctx.row && neighbour.tagName!=='TR'))return
      // Move the neighbour, not the selected subtree. Preserve offsets and
      // inline nodes, and report the edit through Vditor's own undo pipeline.
      if(dir==='up')block.after(neighbour);else block.before(neighbour)
      area.focus({preventScroll:true});s.setBaseAndExtent(a,i,f,j)
      cell.scrollIntoView({block:'nearest',inline:'nearest'})
      updateMoves(panel,table,area)
      placePanel(panel);notify()
    }
    panel.prepend(b)
  }
  updateMoves(panel,table,area)
}
function updateMoves(panel:HTMLElement,table:HTMLElement,area:HTMLElement) {
  const ctx=moveContext(table,area)
  if(!ctx)return
  for(const dir of ['up','down'] as Direction[]){
    const b=panel.querySelector<HTMLButtonElement>('button[data-type='+dir+']')
    if(!b)continue
    const adjacent=dir==='up'?ctx.block.previousElementSibling:ctx.block.nextElementSibling
    b.disabled=!adjacent || (ctx.row && adjacent.tagName!=='TR')
    b.setAttribute('aria-label',(dir==='up'?'上移':'下移')+(ctx.row?'当前行':'表格'))
  }
}
function visibleLine(e:Entry) {
  // The range is live when the user focuses a property input rather than
  // the editable area. Scroll tracking must keep using that original line.
  if(e.caret && e.target.contains(e.caret.startContainer)){
    const r=e.caret.getBoundingClientRect()
    if(r.height>0)return r
  }
  const a=(e.cell ?? e.target).getBoundingClientRect()
  const line = Math.min(a.height,parseFloat(getComputedStyle(e.target).lineHeight) || 24)
  return new DOMRect(a.x,a.y,a.width,line)
}
// A short hyperlink may leave usable space on its actual text line even
// when the paragraph block consumes the whole writing column.
function inlineLineBounds(block:HTMLElement|null,line:DOMRect) {
  if(!block || (block.textContent?.length ?? 0)>1000 || block.childElementCount>32)return
  const range=document.createRange()
  range.selectNodeContents(block)
  let left=Infinity,right=-Infinity
  for(const rect of range.getClientRects())if(rect.bottom>line.top+1 && rect.top<line.bottom-1){
    left=Math.min(left,rect.left);right=Math.max(right,rect.right)
  }
  if(Number.isFinite(left) && right>left)return {left,right}
}
/** A rendered code block has no edit caret. The fallback line describes
 * its header, which can be above painted glyphs that still need clear space. */
function paintedCodeBounds(e:Entry,view:{top:number;bottom:number}){
  if(e.target.dataset.type!=='code-block')return
  const source=e.target.querySelector<HTMLElement>(':scope > .vditor-wysiwyg__pre > code')
  if(source?.contains(e.caret?.startContainer??null)&&e.caret?.getBoundingClientRect().height)return
  const preview=e.target.querySelector<HTMLElement>(':scope > .vditor-wysiwyg__preview code')
  const code=preview?.getClientRects().length?preview:source
  if(!code)return
  const rect=code.getBoundingClientRect()
  const visibleHeight=Math.min(rect.bottom,view.bottom)-Math.max(rect.top,view.top)
  // Bound painting work: actual editing follows the live caret; very long
  // previews keep the existing local anchor rather than scanning all lines.
  if(visibleHeight<=0||rect.height>Math.max(120,(view.bottom-view.top)*.6)||code.childElementCount>128)return
  const range=document.createRange()
  range.selectNodeContents(code)
  const glyphs=range.getBoundingClientRect()
  if(!glyphs.height)return
  const top=Math.max(view.top,glyphs.top),bottom=Math.min(view.bottom,glyphs.bottom)
  if(bottom>top)return {top,bottom}
}
function propertyBlock(target:HTMLElement) {
  return target.tagName==='A'?target.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6,li,td,th')??target
    :target.tagName==='IMG'?target.closest<HTMLElement>('figure,p')??target:target
}
function neighbouringControls(block:HTMLElement,keepFollowingText:boolean) {
  const boxes:DOMRect[]=[]
  const interactive='table,pre,img,figure,[data-type=code-block],[data-type=math-block],p:has(>img),ul:has(>li[data-lmd-fold])'
  for(const dir of ['previousElementSibling','nextElementSibling'] as const){
    let next=block[dir]
    for(let i=0;i<2&&next;i++,next=next[dir]){
      // Preserve the next short prose target after a code block as well; it
      // is the normal mouse exit from code properties on a narrow screen.
      if(next.matches(interactive)||keepFollowingText&&i===0&&dir==='nextElementSibling'&&next.matches('p'))
        boxes.push(next.getBoundingClientRect())
    }
  }
  return boxes
}
/** Native tasks use a hanging checkbox (negative inline margin), so its
 * actual hit rectangle can lie outside the LI's border box. Only a genuine
 * direct task checkbox, or the same primary input inside a loose-list P,
 * widens that LI's compact action anchor. */
function directTaskCheckbox(item:HTMLElement):HTMLInputElement|undefined {
  if(!item.matches('li.vditor-task'))return
  let first=item.firstElementChild
  for(let i=0;i<3&&first?.tagName==='WBR';i++)first=first.nextElementSibling
  if(first?.tagName==='P')first=first.firstElementChild
  for(let i=0;i<3&&first?.tagName==='WBR';i++)first=first.nextElementSibling
  if(first instanceof HTMLInputElement&&first.type==='checkbox'&&first.closest('li')===item)return first
}
function taskCheckboxRects(target:HTMLElement,primary:HTMLInputElement) {
  const items=new Set<HTMLElement>()
  // Only nearby structurally related LIs, never a document-wide checkbox
  // query on selectionchange/scroll. Their actual hit boxes protect the
  // adjacent controls if a vertical fallback moves near them.
  for(const dir of ['previousElementSibling','nextElementSibling'] as const){
    let item=target[dir]
    for(let i=0;i<2&&item instanceof HTMLElement&&item.tagName==='LI';i++,item=item[dir])items.add(item)
  }
  const parent=target.parentElement?.closest<HTMLElement>('li')
  if(parent)items.add(parent)
  const childList=target.lastElementChild
  if(childList?.matches('ul,ol')&&childList.firstElementChild instanceof HTMLElement)items.add(childList.firstElementChild)
  let previous=target.previousElementSibling
  for(let i=0;i<4&&previous instanceof HTMLElement;i++){
    const list=previous.lastElementChild
    const child=list?.lastElementChild
    if(!list?.matches('ul,ol')||!(child instanceof HTMLElement))break
    items.add(child);previous=child
  }
  const boxes=[primary.getBoundingClientRect()]
  for(const item of items){
    const box=directTaskCheckbox(item)?.getBoundingClientRect()
    if(box&&box.width>0&&box.height>0)boxes.push(box)
  }
  return boxes
}
const protectedBoxes=new WeakMap<HTMLElement,readonly DOMRect[]>()
export const panelGuardRects=(panel:HTMLElement)=>protectedBoxes.get(panel)??[]
function applyPosition(panel:HTMLElement,side:string,x:number,y:number,room:number,guards:readonly DOMRect[]) {
  protectedBoxes.set(panel,guards)
  if(panel.dataset.lmdPropertyPlace!==side)panel.dataset.lmdPropertyPlace=side
  for(const [name,value] of [['--lmd-anchor-x',x],['--lmd-anchor-y',y],['--lmd-anchor-room',room]] as const){
    const next=value+'px';if(panel.style.getPropertyValue(name)!==next)panel.style.setProperty(name,next)
  }
}
/** A queued native toolbar refresh for an earlier text click must not
 * replace the current image properties with the ordinary block menu. Only
 * preserve an actually selected image (standalone or inline), and only while the live
 * property panel is already anchored to that exact DOM image. */
export function preserveSelectedImagePanel(panel:HTMLElement,target:HTMLElement|undefined) {
  if(!(target instanceof HTMLImageElement)||!target.matches('img[data-lmd-src]'))return false
  const entry=entries.get(panel)
  if(!entry||entry.target!==target||dismissed===target||!target.isConnected||!entry.area.contains(target)||
      !entry.area.isContentEditable||!panel.isConnected||panel.dataset.lmdTitle!=='图片属性'||
      panel.querySelectorAll(':scope > span > input.vditor-input').length!==3||!panel.getClientRects().length)return false
  const s=getSelection(),p=target.parentNode
  if(!s||s.rangeCount!==1||s.isCollapsed||!p)return false
  const r=s.getRangeAt(0)
  return r.startContainer===p&&r.endContainer===p&&r.endOffset===r.startOffset+1&&p.childNodes[r.startOffset]===target
}
export function forgetPanel(panel:HTMLElement) {
  entries.delete(panel);protectedBoxes.delete(panel)
  for(const name of ['data-lmd-anchor','data-lmd-outside','data-lmd-list-strip','data-lmd-task-strip'])panel.removeAttribute(name)
}
export function anchorPanel(panel:HTMLElement,target:HTMLElement) {
  const area=target.closest<HTMLElement>('.vditor-wysiwyg > .vditor-reset')
  if(!area){entries.delete(panel); delete panel.dataset.lmdAnchor; panel.removeAttribute('data-lmd-task-strip');panel.removeAttribute('data-lmd-list-strip');return}
  const entry:Entry={target,area}
  entries.set(panel,entry)
  panel.dataset.lmdAnchor=''
  placePanel(panel)
}
export function placePanel(panel:HTMLElement) {
  const e=entries.get(panel)
  if(!e || panel.style.display!=='block')return
  if(dismissed===e.target){panel.style.display='none';return}
  if(!e.target.isConnected || !e.area.contains(e.target)){panel.setAttribute('data-lmd-outside','');return}
  selectionEntry(e)
  if(e.target.tagName==='TABLE')updateMoves(panel,e.target,e.area)
  const strip=panel.hasAttribute('data-lmd-action-strip')
  const list=strip&&e.target.tagName==='LI',task=list?directTaskCheckbox(e.target):undefined
  panel.toggleAttribute('data-lmd-list-strip',list)
  panel.toggleAttribute('data-lmd-task-strip',Boolean(task))
  const line=visibleLine(e),pane=e.area.getBoundingClientRect()
  const gap=6, bottom=Math.min(pane.bottom,innerHeight)-gap
  const top=Math.max(pane.top,0)+gap
  const left=Math.max(pane.left,0)+gap,right=Math.min(pane.right,innerWidth)-gap
  const outside=line.bottom<=top-gap||line.top>=bottom+gap||line.right<left-gap||line.left>right+gap
  if(outside){panel.toggleAttribute('data-lmd-outside',true);return}
  if(!list)panel.toggleAttribute('data-lmd-outside',false)
  // The fixed outline rail is a real hit target on desktop, not empty
  // page padding. Wider text can otherwise move an action strip under it.
  const rail=document.getElementById('lmd-outline-rail')
  const railBox=rail&&rail.offsetWidth&&rail.offsetHeight&&getComputedStyle(rail).visibility!=='hidden'?
    rail.getBoundingClientRect():undefined
  const cell=e.cell?.isConnected?e.cell:undefined
  const box=(cell??e.target).getBoundingClientRect()
  const sel=getSelection()
  const marked=sel && !sel.isCollapsed && sel.rangeCount && e.area.contains(sel.anchorNode) && e.area.contains(sel.focusNode)
    ?sel.getRangeAt(0).getBoundingClientRect():undefined
  if(!strip) {
    const view={left:Math.max(0,pane.left),right:Math.min(innerWidth,pane.right),top:Math.max(0,pane.top),bottom:Math.min(innerHeight,pane.bottom)}
    panel.style.setProperty('--lmd-property-max-width',propertyInlineSize(view)+'px')
    const {width,height:visibleHeight}=panel.getBoundingClientRect()
    const height=visibleHeight+Math.max(0,panel.scrollHeight-panel.clientHeight)
    if(!width||!height)return
    const block=propertyBlock(e.target)
    const useText=e.target.tagName==='A'||e.target.matches('h1,h2,h3,h4,h5,h6')
    const text=useText?inlineLineBounds(block,line):undefined
    const useFullBox=(Boolean(cell)||e.target.tagName==='IMG')&&box.height<(view.bottom-view.top)/2
    const painted=paintedCodeBounds(e,view)
    const anchor={
      left:Math.min(text?.left??box.left,line.left,marked?.left??Infinity),
      right:Math.max(text?.right??box.right,line.right,marked?.right??-Infinity),
      top:Math.min(useFullBox?box.top:line.top,painted?.top??Infinity,marked?.top??Infinity),
      bottom:Math.max(useFullBox?box.bottom:line.bottom,painted?.bottom??-Infinity,marked?.bottom??-Infinity),
      lineCenter:painted?(painted.top+painted.bottom)/2:(line.top+line.bottom)/2,selection:Boolean(marked),
    }
    const size={width,height}, neighbours=neighbouringControls(block,e.target.dataset.type==='code-block')
    if(railBox)neighbours.push(railBox)
    let position=placeProperty(view,anchor,size,neighbours)
    if(!position&&painted&&!marked&&view.bottom-view.top<220){
      // In an unusually short editor, neighboring blocks can consume both
      // lanes. Keep the visible code fully clear and prefer preserving the
      // following click target; permit an overlap with a neighbor only if no
      // unoccluded placement above or below could even show a field.
      position=placeProperty(view,anchor,size,neighbours.filter(r=>r.bottom>anchor.bottom))
        ??placeProperty(view,anchor,size,[])
    }
    if(!position){panel.setAttribute('data-lmd-outside','');return}
    applyPosition(panel,position.side,position.x,position.y,position.room,[...neighbours,...(cell?[box]:[])])
    return
  }

  // The compact inline action strips retain their established placement.
  const width=panel.offsetWidth,height=panel.offsetHeight+Math.max(0,panel.scrollHeight-panel.clientHeight)
  if(!width||!height)return
  const stripRight=railBox?Math.min(right,railBox.left-gap):right
  if(list){
    const actual=panel.getBoundingClientRect(),size={width:Math.max(width,actual.width),
      height:Math.max(height,actual.height+Math.max(0,panel.scrollHeight-panel.clientHeight))}
    const view={left,right:stripRight,top,bottom}
    const checkboxGuards=task?taskCheckboxRects(e.target,task):[]
    if(task&&(!checkboxGuards[0].width||!checkboxGuards[0].height)){panel.toggleAttribute('data-lmd-outside',true);return}
    const measure=(wide:boolean)=>{
      const g=listStripGeometry(e.target,e.area,e.caret,line,box,view,size.height,task,wide)
      const controls=checkboxGuards.slice()
      // Keep interactive, marker-column and unknown guards hard. Neighbor
      // prose is a natural-placement obstacle, NOT a joint-placement veto.
      for(const r of g.controls)if(!controls.some(b=>b.left===r.left&&b.right===r.right&&b.top===r.top&&b.bottom===r.bottom))controls.push(r)
      const anchor={left:g.line.left,right:g.line.right,top:g.line.top,bottom:g.line.bottom,lineCenter:(line.top+line.bottom)/2}
      const hard=marked?[...controls,marked]:controls
      return {g,controls,anchor,hard,position:placeTaskStrip(g.band,anchor,size,hard,g.text)}
    }
    let result=measure(false)
    if(!result.position&&(result.g.band.top>top||result.g.band.bottom<bottom))result=measure(true)
    const {g,controls,anchor,hard}=result
    const position=result.position??(marked?placeTaskStrip(g.band,anchor,size,hard):undefined)
    if(!position){panel.toggleAttribute('data-lmd-outside',true);return}
    panel.toggleAttribute('data-lmd-outside',false)
    applyPosition(panel,position.side,position.x,position.y,position.room,[g.line,...controls,...(railBox?[railBox]:[])])
    return
  }
  const gutterRight=Math.max(box.right,line.right,marked?.right??-Infinity)
  const gutterLeft=Math.min(box.left,line.left,marked?.left??Infinity)
  let room=Math.max(1,bottom-top), y=clip((line.top+line.bottom-Math.min(height,room))/2,top,bottom-Math.min(height,room)), x=stripRight-width
  let place='beside'
  if(gutterRight+gap+width<=stripRight) x=gutterRight+gap
  else if(gutterLeft-gap-width>=left) x=gutterLeft-gap-width
  else {
    const minY=Math.min(cell&&box.height<room/2?box.top:line.top,marked?.top??Infinity)
    const maxY=Math.max(cell&&box.height<room/2?box.bottom:line.bottom,marked?.bottom??-Infinity)
    const above=Math.max(0,minY-gap-top), below=Math.max(0,bottom-maxY-gap)
    if(marked&&Math.max(above,below)<24){panel.setAttribute('data-lmd-outside','');return}
    const up=above>=height||(below<height&&above>below)
    room=Math.max(1,up?above:below)
    y=up?minY-gap-Math.min(height,room):maxY+gap
    place=up?'above':'below'
    if(!up){
      let next=e.target.nextElementSibling
      for(let i=0;i<2&&next;i++,next=next.nextElementSibling){
        const r=next.getBoundingClientRect()
        if(r.top<y+height&&r.bottom>y&&r.bottom+gap+height<=bottom){
          y=r.bottom+gap;room=bottom-y
        }else break
      }
    }
  }
  applyPosition(panel,place,clip(x,left,stripRight-width),clip(y,top,bottom-Math.min(height,room)),room,railBox?[railBox]:[])
}
export function trackPanels(root:HTMLElement,onSelection:()=>void) {
  let scheduled=0
  const refresh=()=>{
    if(scheduled)return
    const panel=root.querySelector<HTMLElement>('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
    if(!panel || panel.style.display!=='block')return
    scheduled=requestAnimationFrame(()=>{scheduled=0;placePanel(panel)})
  }
  root.addEventListener('pointerdown',()=>{dismissed=undefined},true)
  root.addEventListener('keydown',ev=>{
    if(ev.key!=='Escape'){dismissed=undefined;return}
    if(ev.isComposing || ev.keyCode===229 || ev.defaultPrevented || document.querySelector('dialog[open]'))return
    const panel=root.querySelector<HTMLElement>('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
    const entry=panel && entries.get(panel)
    if(!entry || !panel || panel.style.display!=='block' || !(ev.target instanceof HTMLElement))return
    // Native link field Escape only restores Vditor's range and leaves the
    // properties visible. Dismiss that exact focused panel before any outer
    // writing-mode Escape handler. Other input/picker semantics stay upstream.
    const linkField=entry.target.tagName==='A' && ev.target instanceof HTMLInputElement &&
      ev.target.classList.contains('vditor-input') && panel.contains(ev.target) &&
      entry.area.isContentEditable && entry.area.contains(entry.target) &&
      !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey
    if(!linkField && !entry.area.contains(ev.target) && !ev.target.closest('.vditor-panel--none > button.vditor-icon'))return
    if(Array.from(root.querySelectorAll<HTMLElement>('.vditor-hint')).some(h=>h.offsetHeight>0))return
    dismissed=entry.target
    if(linkField){
      // A changed display-text field can replace the original text node.
      // Restore a still-live saved caret, or the end of the same link.
      const selection=getSelection(), range=entry.caret?.cloneRange()??document.createRange()
      if(!entry.caret || !entry.target.contains(range.startContainer)){range.selectNodeContents(entry.target);range.collapse(false)}
      entry.area.focus({preventScroll:true});selection?.removeAllRanges();selection?.addRange(range)
      panel.style.display='none'
    }else{panel.style.display='none';entry.area.focus({preventScroll:true})}
    ev.preventDefault();ev.stopImmediatePropagation()
  },true)
  root.addEventListener('scroll',refresh,{capture:true,passive:true})
  document.addEventListener('selectionchange',()=>{onSelection();refresh()})
  window.addEventListener('resize',refresh)
  window.addEventListener('localmd:document-layout',refresh)
  new ResizeObserver(refresh).observe(root)
}
