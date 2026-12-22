import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Move } from './useReorder'

const dragThreshold = 5
const scrollEdge = 36
type Position = { id: string; label: string; after: boolean }
type Drag = { pointer: number; id: string; group: string; label: string; x0: number; y0: number; x: number; y: number; active: boolean }

/** Native HTML drag takes over the OS cursor. Handle tree mouse sorting here instead;
 * tabs keep their native behavior, and keyboard sorting is independent. */
export function useTreePointerSort(viewport: RefObject<HTMLDivElement | null>, move?: Move) {
  const latest = useRef(move)
  latest.current = move
  const [mark, setMark] = useState(''), [source, setSource] = useState('')
  const enabled = !!move
  useEffect(() => {
    const list = viewport.current
    if (!list || !enabled) return
    let drag: Drag | undefined, frame = 0, suppressClick = false
    let preview: HTMLDivElement | undefined
    let hint: { lead: Text; target: HTMLSpanElement; direction: HTMLSpanElement } | undefined
    function createPreview(label: string) {
      const el = document.createElement('div')
      el.className = 'tree-drag-preview'
      el.setAttribute('aria-hidden','true')
      const name = document.createElement('strong')
      name.textContent = label
      const line = document.createElement('small')
      hint = { lead: document.createTextNode(''), target: document.createElement('span'), direction: document.createElement('span') }
      hint.target.className = 'tree-drag-target'
      line.append(hint.lead, hint.target, hint.direction)
      el.append(name,line)
      document.body.append(el)
      preview = el
    }

    function target(): Position | undefined {
      if (!drag || !list || !list.isConnected) return
      const row = document.elementFromPoint(drag.x, drag.y)?.closest<HTMLElement>('[data-sort-id]')
      const id = row?.dataset.sortId
      if (!row || !id || !list.contains(row) || row.dataset.sortGroup !== drag.group || id === drag.id) return
      const rect = row.getBoundingClientRect()
      return { id, label: row.dataset.sortLabel ?? '', after: drag.y >= rect.top + rect.height / 2 }
    }
    function updateMarker() {
      const hit = target()
      setMark(hit ? (hit.after ? 'after:' : 'before:') + hit.id : '')
      if (!drag || !preview || !hint) return
      // Only the filename may truncate; the drop direction must always be readable.
      const lead = hit ? '放在「' : '移到同级条目附近以放置'
      const label = hit?.label ?? ''
      const direction = hit ? (hit.after ? '」下方' : '」上方') : ''
      if (hint.lead.data !== lead) hint.lead.data = lead
      if (hint.target.textContent !== label) hint.target.textContent = label
      if (hint.direction.textContent !== direction) hint.direction.textContent = direction
      preview.toggleAttribute('data-target',!!hit)
      // Fixed-size preview follows the pointer without hit-testing against itself.
      const x = Math.max(8,Math.min(drag.x+16,document.documentElement.clientWidth-248))
      const below = drag.y+14
      const y = below+57<=window.innerHeight-8 ? below : Math.max(8,drag.y-67)
      preview.style.transform='translate('+x+'px,'+y+'px)'
    }
    function scrollSpeed() {
      if (!drag?.active || !list) return 0
      const r = list.getBoundingClientRect()
      if (drag.x < r.left || drag.x > r.right || drag.y < r.top || drag.y > r.bottom) return 0
      if (drag.y < r.top + scrollEdge && list.scrollTop > 0) return -Math.ceil((r.top + scrollEdge - drag.y) / 2)
      if (drag.y > r.bottom - scrollEdge && list.scrollTop + list.clientHeight < list.scrollHeight - 1) return Math.ceil((drag.y - r.bottom + scrollEdge) / 2)
      return 0
    }
    function tick() {
      frame = 0
      const speed = scrollSpeed()
      if (speed && list) {
        list.scrollTop += speed
        updateMarker()
        frame = requestAnimationFrame(tick)
      }
    }
    function finish(accept: boolean) {
      if (!drag) return
      const pending = drag
      const hit = accept && pending.active ? target() : undefined
      drag = undefined
      cancelAnimationFrame(frame); frame = 0
      if (pending.active) {
        document.documentElement.removeAttribute('data-tree-pointer-sort')
        setMark(''); setSource('')
        preview?.remove(); preview=undefined; hint=undefined
        if (list?.hasPointerCapture(pending.pointer)) list.releasePointerCapture(pending.pointer)
      }
      if (hit) latest.current?.(pending.id, hit.id, hit.after)
    }
    function start(e: PointerEvent) {
      if (e.button !== 0 || e.pointerType !== 'mouse') return
      suppressClick = false
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const row = (e.target as Element)?.closest<HTMLElement>('[data-sort-id]')
      if (!row?.dataset.sortId || row.dataset.sortGroup === undefined || !list?.contains(row)) return
      drag = {pointer:e.pointerId,id:row.dataset.sortId,group:row.dataset.sortGroup,label:row.dataset.sortLabel??'',x0:e.clientX,y0:e.clientY,x:e.clientX,y:e.clientY,active:false}
    }
    function moving(e: PointerEvent) {
      if (!drag || drag.pointer !== e.pointerId) return
      if (!(e.buttons & 1)) {finish(false); return}
      drag.x=e.clientX; drag.y=e.clientY
      if (!drag.active) {
        if (Math.hypot(drag.x-drag.x0,drag.y-drag.y0) < dragThreshold) return
        drag.active=true; suppressClick=true
        setSource(drag.id)
        createPreview(drag.label)
        list?.setPointerCapture(e.pointerId)
        document.documentElement.setAttribute('data-tree-pointer-sort','')
      }
      e.preventDefault()
      updateMarker()
      if (!frame && scrollSpeed()) frame=requestAnimationFrame(tick)
    }
    function release(e: PointerEvent) {
      if (!drag || drag.pointer!==e.pointerId || e.button!==0) return
      drag.x=e.clientX;drag.y=e.clientY;finish(true)
    }
    const cancel=()=>finish(false)
    const cancelPointer=(e:PointerEvent)=>{if(drag?.pointer===e.pointerId)cancel()}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&drag?.active){e.preventDefault();e.stopPropagation();cancel()}}
    const click=(e:MouseEvent)=>{if(suppressClick&&e.detail>0){suppressClick=false;e.preventDefault();e.stopPropagation()}}
    list.addEventListener('pointerdown',start)
    list.addEventListener('click',click,true)
    list.addEventListener('lostpointercapture',cancelPointer)
    window.addEventListener('pointermove',moving,{passive:false})
    window.addEventListener('pointerup',release)
    window.addEventListener('pointercancel',cancelPointer)
    window.addEventListener('blur',cancel)
    window.addEventListener('keydown',escape,true)
    return () => {
      cancel()
      list.removeEventListener('pointerdown',start)
      list.removeEventListener('click',click,true)
      list.removeEventListener('lostpointercapture',cancelPointer)
      window.removeEventListener('pointermove',moving)
      window.removeEventListener('pointerup',release)
      window.removeEventListener('pointercancel',cancelPointer)
      window.removeEventListener('blur',cancel)
      window.removeEventListener('keydown',escape,true)
    }
  },[viewport,enabled])
  return (id:string,group:string,label:string) => ({
    'data-sort-id':id,'data-sort-group':group,'data-sort-label':label,'data-sort-source':source===id?true:undefined,
    'data-drop':mark==='before:'+id?'before':mark==='after:'+id?'after':undefined
  })
}
