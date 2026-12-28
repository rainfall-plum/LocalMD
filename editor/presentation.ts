import {documentColumnLimit} from '../shared/documentWidth'
import {updateStandaloneImages} from './standalone-images'
import {documentHeadings,headingTitle,explicitHeadingId,installDocumentAnchors,revealHeading} from './document-anchors'
import {OutlineDescriptorCache,type OutlineProjectionStamp,type OutlineDescriptor} from './outline-descriptor-cache'
// All reader controls live outside Vditor's editable DOM. Neither toggling a
// preference nor copying a code block is permitted to rewrite Markdown.
import type {Mode} from './Editor'
type Appearance = {legacyOrderedMarkers?:unknown;nestedOrderedMarkers?:unknown;reading?:boolean; theme?:string; fullWidth?:boolean; documentWidthPercent?:unknown; toolbar?:string; outlineOpen?:boolean; canSearch?:boolean;canExitMode?:boolean;accessNote?:string;canAccessCopy?:boolean;canTakeover?:boolean}
export function createPresentation(root:HTMLElement, getMode:()=>Mode, emit:(data:object)=>void, renderSource:(source:string)=>string|undefined, projectionStamp:()=>OutlineProjectionStamp) {
  const html=document.documentElement
  const button=(label:string,fn:()=>void) => {
    const b=document.createElement('button'); b.type='button'; b.textContent=label; b.addEventListener('click',fn); return b
  }
  const outline=document.createElement('section'); outline.id='lmd-outline'; outline.hidden=true; outline.tabIndex=-1; outline.setAttribute('aria-label','文档大纲')
  const bar=document.createElement('div'); bar.className='lmd-outline-head'
  const label=document.createElement('strong'); label.textContent='文档大纲'; bar.append(label)
  let railOpener=false
  const toggle=(open:boolean, notify=false, restore=false)=>{
    if(open===!outline.hidden) return
    const focusWasInside=outline.contains(document.activeElement)
    if(!open)hideOutlineTitle()
    outline.hidden=!open;rail.setAttribute('aria-expanded',String(open))
    let returnToHost=false
    if(open){
      railOpener=notify;positionOutline();mark();schedule()
      const current=(list.querySelector<HTMLButtonElement>('[aria-current="location"]') ?? list.querySelector<HTMLButtonElement>('button'))
      ;(current??outline).focus({preventScroll:true})
      if(current){
        const d=current.getBoundingClientRect(),n=list.getBoundingClientRect()
        if(d.top<n.top)list.scrollTop+=d.top-n.top
        else if(d.bottom>n.bottom)list.scrollTop+=d.bottom-n.bottom
      }
    }else if(restore && focusWasInside){
      if(railOpener && rail.getClientRects().length)rail.focus({preventScroll:true})
      else returnToHost=true
    }
    if(notify) emit({type:'outlineToggle',open,returnToHost})
  }
  const list=document.createElement('nav'); list.setAttribute('aria-label','文档标题'); outline.append(bar,list)
  const rail=button('',()=>toggle(outline.hidden,true)); rail.id='lmd-outline-rail'; rail.hidden=true
  rail.setAttribute('aria-label','文档大纲'); rail.title='文档大纲'; rail.setAttribute('aria-controls',outline.id); rail.setAttribute('aria-expanded','false')
  document.body.append(rail,outline)
  // Keep headings whole for navigation and assistive technology. The visual
  // hint lives outside the scrolling list so it isn't clipped at its edges.
  const hint=document.createElement('div');hint.id='lmd-outline-title';hint.hidden=true;hint.setAttribute('aria-hidden','true')
  document.body.append(hint)
  let hintRow:HTMLButtonElement|undefined
  function hideOutlineTitle(){hintRow=undefined;hint.hidden=true}
  function showOutlineTitle(row:HTMLButtonElement){
    if(outline.hidden||!list.contains(row)||row.scrollWidth<=row.clientWidth)return hideOutlineTitle()
    const b=row.getBoundingClientRect(),n=list.getBoundingClientRect(),p=outline.getBoundingClientRect()
    if(b.top>=n.bottom||b.bottom<=n.top)return hideOutlineTitle()
    hintRow=row;hint.textContent=row.textContent;hint.hidden=false
    const margin=8,gap=6,{width,height}=hint.getBoundingClientRect()
    const left=p.left-width-gap>=margin?p.left-width-gap:b.left
    const top=left<b.left?b.top:b.bottom+gap+height<=innerHeight-margin?b.bottom+gap:b.top-height-gap
    hint.style.left=Math.max(margin,Math.min(left,innerWidth-width-margin))+'px'
    hint.style.top=Math.max(margin,Math.min(top,innerHeight-height-margin))+'px'
  }
  const rowFrom=(e:Event)=>e.target instanceof Element?e.target.closest<HTMLButtonElement>('button'):null
  list.addEventListener('pointerover',e=>{const row=rowFrom(e);if(row&&e.pointerType!=='touch')showOutlineTitle(row)})
  list.addEventListener('pointerleave',()=>{
    const row=document.activeElement
    if(row instanceof HTMLButtonElement&&list.contains(row)&&row.matches(':focus-visible'))showOutlineTitle(row)
    else hideOutlineTitle()
  })
  list.addEventListener('focusin',e=>{const row=rowFrom(e);if(row?.matches(':focus-visible'))showOutlineTitle(row)})
  list.addEventListener('focusout',hideOutlineTitle)
  list.addEventListener('click',hideOutlineTitle)
  list.addEventListener('scroll',()=>{if(hintRow)showOutlineTitle(hintRow)})
  // Click rather than pointerdown: a touch scroll/drag isn't a dismissal.
  // Never swallow the event or restore focus on light dismiss: the user may
  // be placing the caret, selecting text, or activating another control.
  document.addEventListener('click',e=>{
    if(!outline.hidden && e.button===0 && !e.composedPath().includes(outline) && !e.composedPath().includes(rail))
      toggle(false,true)
  },true)
  let headings:HTMLElement[]=[], signature='', displayed=-1, timer=0, scrollFrame=0
  const headingDescriptors=new OutlineDescriptorCache(root)
  const describeHeading=(h:HTMLElement):OutlineDescriptor=>[Number(h.tagName[1]),headingTitle(h),explicitHeadingId(h)]
  // Store the authored identity independently of live DOM wrappers. Global
  // heading level changes can replace all wrappers without changing names.
  let outlineIdentity:readonly (readonly [number,string,string])[]=[]
  // Keep all headings in the navigation list so a click can reveal a folded
  // section. Scroll tracking searches only laid-out headings; collapsed
  // descendants have a zero rect and would break the sorted-position search.
  let visibleIndexes:number[]|undefined
  const usesPreview=()=>html.dataset.reading==='yes'||getMode()==='sv'
  function pane() {
    return root.querySelector<HTMLElement>(usesPreview()?'.vditor-preview > .vditor-reset':getMode()==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset')
  }
  installDocumentAnchors(root,pane,()=>{visibleIndexes=undefined;mark()},renderSource)
  function mark() {
    // A visible position:fixed rail has a null offsetParent in Chromium.
    // Skip tracking only when neither outline surface is laid out.
    if(!headings.length || (outline.hidden && !rail.getClientRects().length)) return
    const top=root.querySelector('.vditor-content')?.getBoundingClientRect().top ?? 0
    const visible=visibleIndexes??=headings.flatMap((h,i)=>h.getClientRects().length?[i]:[])
    let lo=0,hi=visible.length
    while(lo<hi){ const mid=(lo+hi)>>>1; if(headings[visible[mid]].getBoundingClientRect().top<=top+36)lo=mid+1;else hi=mid }
    const scroller=usesPreview()?pane()?.parentElement:pane()
    const atEnd=scroller && scroller.scrollTop>0 && scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<=2
    const idx=visible[atEnd?visible.length-1:Math.max(0,lo-1)]??-1; if(idx===displayed)return
    list.children[displayed]?.removeAttribute('aria-current');list.children[idx]?.setAttribute('aria-current','location')
    rail.querySelector('.is-current')?.classList.remove('is-current'); rail.children[Math.min(idx,rail.children.length-1)]?.classList.add('is-current')
    displayed=idx
  }
  let toolbarPreference: 'compact'|'full'|'hidden'|undefined
  function setToolsExpanded(expanded:boolean){
    html.dataset.toolsExpanded=expanded?'yes':'no'
    expandTools.textContent=expanded?'收起':'更多格式';expandTools.setAttribute('aria-expanded',String(expanded))
  }
  const expandTools=button('更多格式',()=>{
    if(html.dataset.reading==='yes'||root.classList.contains('locked')||html.dataset.toolbar==='hidden')return
    setToolsExpanded(html.dataset.toolsExpanded!=='yes')
  })
  expandTools.className='lmd-more-tools';setToolsExpanded(false)
  const guard=document.getElementById('guard')
  const accessTools=document.createElement('div');accessTools.className='localmd-access-tools'
  const accessNote=document.createElement('span');accessNote.className='localmd-access-note'
  const copyAction=button('复制正文',()=>emit({type:'accessCopy'})),takeover=button('接管编辑',()=>emit({type:'accessTakeover'}))
  accessTools.append(accessNote,copyAction,takeover)
  let toolbar:Element|null=null, lastOutlineInset=-1
  // In narrow or zoomed layouts the toolbar may span multiple lines. Anchor
  // below its real lower edge, including any visible format warning above it.
  function positionOutline(){
    const inset=Math.ceil(Math.max(0,toolbar?.getBoundingClientRect().bottom??0,guard?.getBoundingClientRect().bottom??0))+8
    if(inset!==lastOutlineInset){lastOutlineInset=inset;html.style.setProperty('--outline-controls-bottom',inset+'px')}
  }
  const observeControls=new ResizeObserver(positionOutline)
  if(guard)observeControls.observe(guard)
  function positionTools() {
    const bar=root.querySelector('.vditor-toolbar')
    if(html.dataset.reading!=='yes'&&(html.dataset.toolbar==='compact'||html.dataset.toolbar==='full')){if(bar && expandTools.parentNode!==bar)bar.append(expandTools)}
    else if(expandTools.isConnected)expandTools.remove()
    if(bar && accessNote.textContent){if(accessTools.parentNode!==bar||bar.lastElementChild!==accessTools)bar.append(accessTools)}else accessTools.remove()
    if(toolbar!==bar){
      if(toolbar)observeControls.unobserve(toolbar)
      toolbar=bar
      if(toolbar)observeControls.observe(toolbar)
      positionOutline()
    }
  }
  // A different editor/reader pane must never keep clickable headings from the
  // previous one while Vditor rebuilds (split preview is asynchronous).
  function resetHeadings(){
    headingDescriptors.reset()
    hideOutlineTitle()
    clearTimeout(timer);timer=0;headings=[];outlineIdentity=[];visibleIndexes=undefined;signature='';displayed=-1
    if(list.contains(document.activeElement))outline.focus({preventScroll:true})
    list.replaceChildren();const pending=document.createElement('p');pending.textContent='正在读取标题…';list.append(pending)
    rail.replaceChildren();rail.hidden=true;list.setAttribute('aria-busy','true')
  }
  function jumpOutline(index:number){
    const current=pane()
    if(!current)return
    let heading=headings[index]
    if(!heading?.isConnected||!current.contains(heading)){
      // A real click may arrive during the debounce after the editor rebuilt
      // its DOM. Refresh once only on this stale path; the common click uses
      // the existing element. Do not use the index in an unrelated revision.
      const previous=outlineIdentity
      clearTimeout(timer);rebuild()
      if(current!==pane()||previous.length!==outlineIdentity.length||
         previous.some((item,i)=>item[1]!==outlineIdentity[i]?.[1]||item[2]!==outlineIdentity[i]?.[2]))return
      heading=headings[index]
    }
    if(!heading?.isConnected||!current.contains(heading))return
    revealHeading(heading);visibleIndexes=undefined;mark()
  }
  function rebuild() {
    list.removeAttribute('aria-busy')
    timer=0
    // A real click may rebuild before the root observer's queued callback.
    // Process those records now without losing the existing image update.
    const stamp=projectionStamp()
    if(stamp.eligible){
      const pending=observer.takeRecords()
      if(pending.length)observeChanges(pending,false)
    }
    positionTools()
    const active=pane()
    headings=documentHeadings(active)
    visibleIndexes=undefined
    const descriptors=headingDescriptors.resolve(active,headings,stamp,describeHeading)
    outlineIdentity=descriptors
    const next=JSON.stringify(descriptors); const same=signature===next
    if(!same) {
      hideOutlineTitle()
      signature=next;displayed=-1
      const frag=document.createDocumentFragment(); const focused=list.contains(document.activeElement)?Array.prototype.indexOf.call(list.children,document.activeElement):-1
      descriptors.forEach(([level,text],index)=>{
        const b=button(text||'无标题',()=>jumpOutline(index))
        b.style.setProperty('--level',String(level));frag.append(b)
      }); list.replaceChildren(frag)
      if(!outline.hidden && (focused>=0 || document.activeElement===outline)){
        const next=list.children[Math.min(Math.max(0,focused),list.children.length-1)] as HTMLElement|undefined
        ;(next??outline).focus({preventScroll:true})
      }
      if(!headings.length){const p=document.createElement('p');p.textContent='此文档没有标题';list.append(p)}
      rail.replaceChildren(...descriptors.slice(0,12).map(([l])=>{const s=document.createElement('i');s.style.width=Math.max(8,21-2*l)+'px';return s}))
      rail.hidden=!headings.length
    }
    mark()
  }
  function schedule(){if(!timer) timer=window.setTimeout(rebuild,140)}
  updateStandaloneImages(root)
  function observeChanges(records:MutationRecord[],defer=true){
    updateStandaloneImages(root,records)
    headingDescriptors.invalidate(records)
    if(defer)schedule()
  }
  const observer=new MutationObserver(records=>observeChanges(records));observer.observe(root,{childList:true,subtree:true,characterData:true})
  const foldObserver=new MutationObserver(()=>{visibleIndexes=undefined;mark()})
  foldObserver.observe(root,{subtree:true,attributes:true,attributeFilter:['data-lmd-fold']})
  window.addEventListener('scroll',()=>{if(!scrollFrame)scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;mark();hideCode()})},true)
  outline.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      const items=[...list.querySelectorAll('button')],i=items.indexOf(document.activeElement as HTMLButtonElement)
      if(i>=0){
        e.preventDefault()
        const next=items[(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]
        next.focus();showOutlineTitle(next)
      }
    }
  })
  // Modal displays only blob URLs already decoded by LocalMD, never document
  // URLs or HTML. No changes are made to editable media nodes.
  const viewer=document.createElement('dialog');viewer.id='lmd-zoom';viewer.setAttribute('aria-label','图片预览')
  const viewerBar=document.createElement('header'),name=document.createElement('strong'),canvas=document.createElement('div'),photo=new Image()
  const natural=button('原始大小',()=>{const active=canvas.classList.toggle('actual');natural.textContent=active?'适应窗口':'原始大小';natural.setAttribute('aria-pressed',String(active))})
  const dismiss=button('关闭',()=>viewer.close());dismiss.setAttribute('aria-label','关闭图片预览')
  const zoom=(factor:number)=>{
    const width=photo.clientWidth
    canvas.classList.add('actual')
    photo.style.width=Math.min(6000,Math.max(40,width*factor))+'px'
    photo.style.maxHeight='none'
    natural.textContent='适应窗口'
  }
  const resetZoom=()=>{photo.style.width='';photo.style.maxHeight=''}
  natural.addEventListener('click',resetZoom)
  viewer.addEventListener('close',resetZoom)
  canvas.addEventListener('wheel',e=>{
    if(!e.ctrlKey)return
    e.preventDefault();zoom(e.deltaY<0?1.2:1/1.2)
  },{passive:false})
  viewerBar.append(name,natural,dismiss);canvas.append(photo);viewer.append(viewerBar,canvas);document.body.append(viewer)
  viewer.addEventListener('close',()=>{photo.removeAttribute('src');canvas.classList.remove('actual');natural.textContent='原始大小';natural.setAttribute('aria-pressed','false')})
  viewer.addEventListener('click',e=>{if(e.target===viewer||e.target===canvas)viewer.close()})
  function showImage(e:MouseEvent, force:boolean) {
    if(!(e.target instanceof HTMLImageElement) || !root.contains(e.target) || !e.target.src.startsWith('blob:'))return
    // Native click still edits an inline image in rich modes; double click
    // opens it there. Preview and read-only images open on a single click.
    if(!force && !e.target.closest('.vditor-preview,#editor.locked'))return
    if(viewer.open)return
    e.preventDefault(); e.stopImmediatePropagation()
    name.textContent=e.target.alt||'图片预览';photo.alt=name.textContent;photo.src=e.target.src;viewer.showModal();dismiss.focus()
  }
  window.addEventListener('click', e=>showImage(e,false),true)
  window.addEventListener('dblclick', e=>showImage(e,true),true)

  const codeTools=document.createElement('div');codeTools.id='lmd-code-tools';codeTools.hidden=true
  const codeLabel=document.createElement('span');let currentCode:HTMLElement|undefined
  const copy=button('复制',()=>{
    if(!currentCode?.isConnected)return
    const code=currentCode.textContent||''
    const selection=getSelection(), range=selection?.rangeCount?selection.getRangeAt(0).cloneRange():undefined
    const previous=document.activeElement as HTMLElement|null
    const buffer=document.createElement('textarea');buffer.value=code;buffer.className='lmd-copy-buffer';document.body.append(buffer);buffer.select()
    let ok=false;try{ok=document.execCommand('copy')}catch{/* unavailable in some enterprise browser configurations */}
    buffer.remove();previous?.focus({preventScroll:true})
    if(range && selection && range.commonAncestorContainer.isConnected){selection.removeAllRanges();selection.addRange(range)}
    copy.textContent=ok?'已复制':'无法复制'
  })
  copy.addEventListener('mousedown',e=>e.preventDefault());codeTools.append(codeLabel,copy);document.body.append(codeTools)
  function hideCode(){codeTools.hidden=true;currentCode=undefined}
  function findCode(el:Element|null){
    return el?.closest('pre')?.querySelector<HTMLElement>(':scope > code')
  }
  function showCode(el:Element|null){
    const code=findCode(el); if(!code||!root.contains(code)||!code.closest('.vditor-preview,.vditor-ir__preview,.vditor-wysiwyg__preview')||code.querySelector('img,math')||code.classList.contains('language-plantuml')||code.classList.contains('language-puml')){hideCode();return}
    const box=code.getBoundingClientRect();if(box.width<90||box.height<18){hideCode();return}
    if(currentCode!==code)copy.textContent='复制';currentCode=code
    // Highlighted blocks already print their language in the body header.
    // Keep the copy affordance, not a second label; unlabelled blocks retain context.
    codeLabel.hidden=!!code.dataset.localmdLanguage
    codeLabel.textContent=codeLabel.hidden?'':([...code.classList].find(c=>c.startsWith('language-'))?.slice(9)||'代码')
    codeTools.hidden=false;const size=codeTools.getBoundingClientRect()
    codeTools.style.left=Math.max(4,Math.min(innerWidth-size.width-6,box.right-size.width-6))+'px'
    codeTools.style.top=Math.max(3,box.top+3)+'px'
  }
  document.addEventListener('pointerover',e=>{if(e.target instanceof Element && !codeTools.contains(e.target))showCode(e.target)})
  document.addEventListener('pointerout',e=>{if(!e.relatedTarget)hideCode()})
  let canSearch=false, canExitMode=false
  window.addEventListener('keydown',e=>{
    if(canSearch&&!e.isComposing && (e.ctrlKey||e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='k') {e.preventDefault();e.stopImmediatePropagation();emit({type:'search'})}
    else if(e.key==='Escape'&&!e.isComposing&&!outline.hidden&&!viewer.open){
      if(outline.contains(e.target as Node)){e.preventDefault();e.stopPropagation()}
      toggle(false,true,true)
    } else if(canExitMode && e.key==='Escape' && !e.repeat && !e.defaultPrevented && !e.isComposing && e.keyCode!==229 &&
      !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !viewer.open && e.target instanceof HTMLElement &&
      (html.dataset.reading==='yes'||e.target.matches('.vditor-reset[contenteditable],textarea.vditor-sv'))){
      // The editor is a separate browsing context. Its IME, completion, code source
      // and block property panels own Escape first, before the writing surface exits.
      const point=getSelection()?.anchorNode
      const element=point instanceof HTMLElement?point:point?.parentElement
      if(html.dataset.reading!=='yes' && element?.closest('.vditor-wysiwyg__pre,.vditor-ir__marker--pre'))return
      if(Array.from(root.querySelectorAll<HTMLElement>('.vditor-hint,.vditor-panel--none')).some(el=>el.offsetHeight>0))return
      e.preventDefault();e.stopImmediatePropagation();emit({type:'exitMode'})
    }
  },true)
  let widthFrame=0,lastWidth=''
  function measureWidth(){
    if(widthFrame)return
    widthFrame=requestAnimationFrame(()=>{
      widthFrame=0
      const el=pane()
      if(!el||!el.clientWidth||!el.getClientRects().length)return
      const style=getComputedStyle(el), width=el.clientWidth, column=Math.max(0,Math.min(width,Math.round(width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))))
      const mode=getMode(),reading=html.dataset.reading==='yes',signature=[width,column,mode,reading].join(':')
      if(signature===lastWidth)return
      lastWidth=signature;emit({type:'contentWidth',pane:width,column,mode,reading});mark()
    })
  }
  function setWidthPercent(value:unknown){
    const limit=documentColumnLimit(value),old=html.style.getPropertyValue('--body-max')
    if(limit?old!==limit:old){
      if(limit)html.style.setProperty('--body-max',limit);else html.style.removeProperty('--body-max')
      // Heading nodes did not change. The measurement's animation frame
      // updates outline selection using the existing cached heading nodes.
    }
    measureWidth()
  }
  function apply(a:Appearance) {
    canExitMode=!!a.canExitMode
    const reader=a.reading?'yes':'no'
    if(html.dataset.reading!==reader)resetHeadings()
    html.dataset.reading=reader
    html.dataset.newOrderedMarkers=a.nestedOrderedMarkers==='lower-alpha'||a.nestedOrderedMarkers==='lower-roman'||a.nestedOrderedMarkers==='decimal'?a.nestedOrderedMarkers:''
    html.dataset.legacyOrderedMarkers=a.legacyOrderedMarkers==='lower-alpha'||a.legacyOrderedMarkers==='lower-roman'?a.legacyOrderedMarkers:'decimal'
    html.dataset.theme=a.theme==='dark'?'dark':'light';html.dataset.width=a.fullWidth?'full':'normal'
    setWidthPercent(a.documentWidthPercent)
    const nextToolbar=a.toolbar==='full'||a.toolbar==='hidden'?a.toolbar:'compact'
    // The setting chooses the default; local expand/collapse is temporary.
    // Other appearance updates and a temporary reading-mode hide must not
    // overwrite that choice. An actual preference change starts a new default.
    if(reader==='no'&&toolbarPreference!==nextToolbar){toolbarPreference=nextToolbar;setToolsExpanded(nextToolbar==='full')}
    html.dataset.toolbar=reader==='yes'?'hidden':nextToolbar
    accessNote.textContent=a.accessNote||'';accessNote.title=a.accessNote||''
    if (!a.canTakeover || reader==='yes') cancelTakeoverFocus()
    copyAction.hidden=!a.canAccessCopy;takeover.hidden=!a.canTakeover
    positionTools();canSearch=!!a.canSearch;toggle(!!a.outlineOpen);schedule()
  }
  window.addEventListener('resize',()=>{hideCode();positionOutline();if(hintRow)showOutlineTitle(hintRow);schedule();measureWidth()})
  window.addEventListener('pagehide',()=>{headingDescriptors.reset();observer.disconnect();foldObserver.disconnect();observeControls.disconnect();clearTimeout(timer);cancelAnimationFrame(scrollFrame)})
  let pendingHandback: (()=>void)|undefined
  function cancelTakeoverFocus(){pendingHandback?.()}
  function restoreTakeoverFocus(until:number) {
    cancelTakeoverFocus()
    const eligible=()=>Date.now()<until && !document.hidden && document.activeElement===document.body &&
      takeover.isConnected && !takeover.hidden && !!takeover.getClientRects().length && !document.querySelector('dialog[open]')
    if (!eligible()) return
    if (document.hasFocus()) {takeover.focus({preventScroll:true});return}
    // Chrome can report the parent iframe focused one input task before this
    // document has focus. Listen only for this handback; never poll for focus.
    const guard=new AbortController(), opts={signal:guard.signal}, capture={...opts,capture:true}
    let frame=0
    const cancel=()=>{guard.abort();clearTimeout(timer);cancelAnimationFrame(frame);pendingHandback=undefined}
    const timer=window.setTimeout(cancel,until-Date.now())
    pendingHandback=cancel
    function attempt(){
      if(!eligible()){cancel();return}
      if(document.hasFocus()){cancel();takeover.focus({preventScroll:true})}
    }
    function atPaint(){cancelAnimationFrame(frame);frame=requestAnimationFrame(attempt)}
    window.addEventListener('focus',()=>{attempt();if(!guard.signal.aborted)atPaint()},opts)
    window.addEventListener('blur',cancel,opts)
    window.addEventListener('pagehide',cancel,opts)
    document.addEventListener('visibilitychange',cancel,capture)
    document.addEventListener('pointerdown',cancel,capture)
    document.addEventListener('keydown',cancel,capture)
    document.addEventListener('focusin',e=>{if(e.target!==document.body)cancel()},capture)
    atPaint()
  }
  return {apply,setWidthPercent,schedule,resetHeadings,restoreTakeoverFocus,cancelTakeoverFocus,ready(){positionTools();schedule();measureWidth()}}
}
