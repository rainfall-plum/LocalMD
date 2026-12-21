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
export function anchorPanel(panel:HTMLElement,target:HTMLElement) {
  const area=target.closest<HTMLElement>('.vditor-wysiwyg > .vditor-reset')
  if(!area){entries.delete(panel); delete panel.dataset.lmdAnchor; return}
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
  const line=visibleLine(e),pane=e.area.getBoundingClientRect()
  const gap=6, bottom=Math.min(pane.bottom,innerHeight)-gap
  let top=Math.max(pane.top,0)+gap
  const left=Math.max(pane.left,0)+gap,right=Math.min(pane.right,innerWidth)-gap
  const outside=line.bottom<=top-gap||line.top>=bottom+gap||line.right<left-gap||line.left>right+gap
  panel.toggleAttribute('data-lmd-outside',outside)
  if(outside)return
  // Read the intrinsic height even when a previous placement constrained it.
  // Fixed positioning does not affect the scrollable Markdown layout.
  const width=panel.offsetWidth, height=panel.offsetHeight + Math.max(0,panel.scrollHeight-panel.clientHeight)
  if(!width||!height)return
  const strip=panel.hasAttribute('data-lmd-action-strip')
  const cell=e.cell?.isConnected?e.cell:undefined
  const box=(cell??e.target).getBoundingClientRect()
  const isInline=['A','IMG','SUP','SPAN'].includes(e.target.tagName)
  const pad=getComputedStyle(e.area)
  const columnL=pane.left+(parseFloat(pad.paddingLeft)||0), columnR=pane.right-(parseFloat(pad.paddingRight)||0)
  // Keep a full writing column clear if there is a gutter. For a table,
  // the active cell itself is the protected region, not the entire table.
  const sel=getSelection()
  const marked=sel && !sel.isCollapsed && sel.rangeCount && e.area.contains(sel.anchorNode) && e.area.contains(sel.focusNode)
    ?sel.getRangeAt(0).getBoundingClientRect():undefined
  let gutterRight=Math.max(cell?box.right:Math.max(isInline?columnR:box.right,line.right),marked?.right ?? -Infinity)
  let gutterLeft=Math.min(cell?box.left:Math.min(isInline?columnL:box.left,line.left),marked?.left ?? Infinity)

  let room=Math.max(1,bottom-top),y=clip((line.top+line.bottom-Math.min(height,room))/2,top,bottom-Math.min(height,room)), x=right-width
  const linkBlock=e.target.tagName==='A'?e.target.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6,li,td,th'):null
  // The link form needs breathing room from prose, independent of the viewport inset.
  const sideGap=linkBlock?20:gap, verticalGap=linkBlock?14:gap
  if(linkBlock && gutterRight+sideGap+width>right && gutterLeft-sideGap-width<left){
    const row=inlineLineBounds(linkBlock,line)
    if(row){
      const end=Math.max(row.right,marked?.right ?? -Infinity),start=Math.min(row.left,marked?.left ?? Infinity)
      const leftEdge=end+sideGap+width<=right?end+sideGap:start-sideGap-width
      // The inline lane should not steal the click target of a neighbouring
      // code block, image, formula or table. Only check adjacent siblings.
      const obscures=[linkBlock.previousElementSibling,linkBlock.nextElementSibling].some(block=>{
        if(!block?.matches('table,pre,[data-type=code-block],[data-type=math-block],p:has(>img)'))return false
        const r=block.getBoundingClientRect()
        return r.left<leftEdge+width && r.right>leftEdge && r.top<y+Math.min(height,room) && r.bottom>y
      })
      if(leftEdge>=left && !obscures){gutterRight=end;gutterLeft=start}
    }
  }
  let place='beside'
  if(gutterRight+sideGap+width<=right) x=gutterRight+sideGap
  else if(gutterLeft-sideGap-width>=left) x=gutterLeft-sideGap-width
  else {
    // Prefer end-alignment with the writing surface, not a screen corner.
    const minY=Math.min(cell && box.height<room/2?box.top:line.top,marked?.top ?? Infinity)
    const maxY=Math.max(cell && box.height<room/2?box.bottom:line.bottom,marked?.bottom ?? -Infinity)
    let above=Math.max(0,minY-verticalGap-top)
    const below=Math.max(0,bottom-maxY-verticalGap)
    if(!strip && Math.max(above,below)<48 && top>gap){top=gap;above=Math.max(0,minY-verticalGap-top)}
    // If a multi-block selection fills the entire viewport, leave it visible.
    if(marked && Math.max(above,below)<24){panel.setAttribute('data-lmd-outside','');return}
    const up=above>=height || (below<height && above>below)
    room=Math.max(1,up?above:below)
    y=up?minY-verticalGap-Math.min(height,room):maxY+verticalGap
    place=up?'above':'below'
    // If the form would cover a short following paragraph or image, see
    // whether it can sit just beyond it. Bound the lookahead to two blocks;
    // never walk the document on scroll.
    if(!up){
      let next=(linkBlock??e.target).nextElementSibling
      for(let i=0;i<2 && next;i++,next=next.nextElementSibling){
        const r=next.getBoundingClientRect()
        if(r.top<y+height && r.bottom>y && r.bottom+verticalGap+height<=bottom){
          y=r.bottom+verticalGap;room=bottom-y
        } else break
      }
    }
    // A very tall image or a short, zoomed viewport can exhaust both
    // lanes; cap the form to the pane and keep the actual caret uncovered.
    if(room<24 && !strip && right-left>width+sideGap && (line.left-left>width+sideGap||right-line.right>width+sideGap)){
      x=line.left-left>width+sideGap?left:right-width; room=bottom-top; y=top;place='beside'
    }
  }
  panel.dataset.lmdPropertyPlace=place
  panel.style.setProperty('--lmd-anchor-x',clip(x,left,right-width)+'px')
  panel.style.setProperty('--lmd-anchor-y',clip(y,top,bottom-Math.min(height,room))+'px')
  panel.style.setProperty('--lmd-anchor-room',room+'px')
}
export function trackPanels(root:HTMLElement) {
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
    // Let the focused field/picker or Vditor completion consume its own Escape.
    if(!entry.area.contains(ev.target) && !ev.target.closest('.vditor-panel--none > button.vditor-icon'))return
    if(Array.from(root.querySelectorAll<HTMLElement>('.vditor-hint')).some(h=>h.offsetHeight>0))return
    dismissed=entry.target;panel.style.display='none';entry.area.focus({preventScroll:true})
    ev.preventDefault();ev.stopImmediatePropagation()
  },true)
  root.addEventListener('scroll',refresh,{capture:true,passive:true})
  document.addEventListener('selectionchange',refresh)
  window.addEventListener('resize',refresh)
  new ResizeObserver(refresh).observe(root)
}
