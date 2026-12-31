import { Fragment, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import './choiceSelect.css'

type Choice = { value: string; label: string; identity?:string }
const identity = (option:Choice) => option.identity ?? option.value
type Props = {
  label: string; value: string; options: readonly Choice[]; onChange: (value: string) => void
  disabled?: boolean; id?: string; describedBy?:string; className?: string; matchTriggerWidth?: boolean; triggerRef?: RefObject<HTMLButtonElement | null>
}
const rowHeight = 36
const listHeight = 250
const edge = 8
const gap = 8
const listInset = 6

/** Native top layer keeps the list in its modal's accessibility tree without clipping it to a scroller. */
export function ChoiceSelect({label, value, options, onChange, disabled, id, describedBy, className, matchTriggerWidth = false, triggerRef}: Props) {
  const name = useId(), localTrigger = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null)
  const trigger = triggerRef ?? localTrigger
  const [open, setOpen] = useState(false), [activeIdentity, setActiveIdentity] = useState<string>(), [offset, setOffset] = useState(0)
  const selected = options.findIndex(o => o.value === value)
  const active = options.findIndex(o => identity(o) === activeIdentity)
  const buffer = useRef({text: '', at: 0})
  const count = options.length
  const setActive = (i:number) => setActiveIdentity(options[i]&&identity(options[i]))
  const expand = () => {setActive(Math.max(0, selected)); setOpen(true)}
  function choose(key: string | undefined) {
    const next=options.find(o=>identity(o)===key)
    if (!next) return
    setOpen(false)
    if (next.value !== value) onChange(next.value)
    trigger.current?.focus({preventScroll:true})
  }
  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current!, menu = list.current!
    if (disabled || !count) {setOpen(false); return}
    menu.showPopover?.()
    function place() {
      const r = button.getBoundingClientRect()
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight
      if (!button.checkVisibility() || r.bottom < 0 || r.top > h) {setOpen(false); return}
      const panel = button.closest('dialog[open]')?.getBoundingClientRect()
      const minLeft = Math.max(edge, panel?.left ?? edge)
      const maxRight = Math.min(w - edge, panel?.right ?? w - edge)
      if (maxRight <= minLeft) {setOpen(false); return}
      const above = Math.max(0, r.top - edge - gap), below = Math.max(0, h - edge - r.bottom - gap)
      const height = Math.min(listHeight, count * rowHeight + 2 * (listInset + 1))
      const upward = below < height && above > below
      const maxHeight = Math.min(height, upward ? above : below)
      const width = Math.min(matchTriggerWidth ? r.width : Math.max(r.width, 192), maxRight - minLeft)
      Object.assign(menu.style, {width: width+'px', maxHeight:maxHeight+'px',
        left:Math.max(minLeft,Math.min(r.left,maxRight-width))+'px', top:(upward?r.top-gap-maxHeight:r.bottom+gap)+'px'})
    }
    place()
    let raf = 0
    const schedule = (e?: Event) => {if (e?.target===menu || raf) return; raf=requestAnimationFrame(()=>{raf=0;place()})}
    const outside = (e: Event) => {if(e.target instanceof Node && !button.contains(e.target) && !menu.contains(e.target))setOpen(false)}
    const ro = new ResizeObserver(()=>schedule());ro.observe(button)
    window.addEventListener('resize',schedule); document.addEventListener('scroll',schedule,true)
    document.addEventListener('pointerdown',outside,true); document.addEventListener('focusin',outside,true)
    return () => {
      cancelAnimationFrame(raf);ro.disconnect();window.removeEventListener('resize',schedule)
      document.removeEventListener('scroll',schedule,true); document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true)
      if(menu.matches(':popover-open'))menu.hidePopover()
      buffer.current.text=''
    }
  }, [open, count, disabled, matchTriggerWidth])
  useLayoutEffect(()=>{
    const el=list.current
    if(!open || !el)return
    // Catalog refresh can change the option order while a keyboard user is
    // choosing a directory. Never retarget that choice to an array position.
    // If its value disappears, dismiss the picker instead of selecting its
    // replacement; the combobox still owns keyboard focus.
    if(active<0){setOpen(false);return}
    const top=active*rowHeight, bottom=top+rowHeight
    if(top<el.scrollTop)el.scrollTop=top
    else if(bottom>el.scrollTop+el.clientHeight-2*listInset)el.scrollTop=bottom-el.clientHeight+2*listInset
    setOffset(el.scrollTop)
  },[open,active,count])
  function key(e: KeyboardEvent<HTMLButtonElement>){
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229) return
    if(e.key==='Tab'){setOpen(false);return}
    if(e.key==='Escape'&&open){e.preventDefault();e.stopPropagation();setOpen(false);return}
    if(e.key==='Enter' || e.key===' ' || e.key==='ArrowDown' || e.key==='ArrowUp' || e.key==='Home' || e.key==='End'){
      e.preventDefault(); e.stopPropagation()
      if(!open){expand();return}
      if(e.key==='Enter'||e.key===' '){choose(activeIdentity);return}
      setActive(e.key==='Home'?0:e.key==='End'?count-1: Math.min(count-1, Math.max(0,active+(e.key==='ArrowDown'?1:-1))))
    } else if(open && e.key.length===1 && !e.ctrlKey && !e.metaKey && !e.altKey){
      const now=performance.now(), key=e.key.toLocaleLowerCase()
      const prefix=(now-buffer.current.at<700?buffer.current.text:'')+key
      buffer.current={text:prefix,at:now}
      for(let n=1;n<=count;n++){const i=(active+n)%count;if(options[i].label.toLocaleLowerCase().startsWith(prefix)){setActive(i);break}}
    }
  }
  const windowed=count>80
  const first=windowed?Math.max(0,Math.floor(offset/rowHeight)-3):0
  const last=windowed?Math.min(count,first+Math.ceil(listHeight/rowHeight)+7):count
  // Retain the active option as one extra row when a pointer scrolls the
  // virtual window away from keyboard focus. aria-activedescendant must
  // always reference an existing option, without mounting the full list.
  const windowRows=Array.from({length:Math.max(0,last-first)},(_,i)=>first+i)
  if(open && active>=0 && (active<first || active>=last))windowRows.push(active)
  windowRows.sort((a,b)=>a-b)
  const text=options[selected]?.label??'未选择'
  return <span className={'choice-select'+(className?' '+className:'')}>
    <button id={id} ref={trigger} type="button" className="choice-trigger" role="combobox" aria-label={label} aria-describedby={describedBy}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open?name:undefined}
      aria-activedescendant={open&&active>=0?name+'-'+active:undefined} title={text}
      disabled={disabled||!count} onClick={()=>open?setOpen(false):expand()} onKeyDown={key}>
      <span>{text}</span><ChevronDown size={15} aria-hidden="true"/>
    </button>
    {open&&<div ref={list} id={name} popover="manual" role="listbox" aria-label={label}
      className="choice-list" onScroll={windowed?e=>setOffset(e.currentTarget.scrollTop):undefined}>
      {windowRows.map((i,j)=>{const o=options[i],previous=windowRows[j-1]??-1;return <Fragment key={identity(o)}>
        {i>previous+1&&<div aria-hidden="true" style={{height:(i-previous-1)*rowHeight}}/>}
        <div id={name+'-'+i} role="option" aria-selected={i===selected} aria-setsize={count} aria-posinset={i+1} title={o.label}
          className={'choice-option'+(i===active?' current':'')}
          onMouseDown={e=>e.preventDefault()} onClick={()=>choose(identity(o))}>
          <span>{o.label}</span>{i===selected&&<Check size={15} aria-hidden="true"/>}
        </div>
      </Fragment>})}
      {count>(windowRows.at(-1)??-1)+1&&<div aria-hidden="true" style={{height:(count-(windowRows.at(-1)??-1)-1)*rowHeight}}/>}
    </div>}
  </span>
}
