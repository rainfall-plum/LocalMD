import {headerLanguageControl,type HeaderLanguageWriter} from './code-header-language'
// The copy action belongs to a logical fence, not to the transient highlighted
// PRE. Keep all control DOM outside Vditor's source/projection/undo trees.
const sourceSelector=':scope > :is(.vditor-wysiwyg__pre,.vditor-ir__marker--pre) > code'
const previewSelector=':scope > :is(.vditor-wysiwyg__preview,.vditor-ir__preview) > code'
const excludedLanguages=new Set(['abc','chart','echarts','flowchart','graphviz','markmap','math','mermaid','mindmap','plantuml','puml','smiles','wavedrom','media'])
const visible=(el:HTMLElement|null):el is HTMLElement=>{
  if(!el?.isConnected||getComputedStyle(el).visibility==='hidden')return false
  // IR retains a collapsed marker PRE even when showing just its preview.
  // It has client rects, but is not a displayed code surface.
  const box=el.getBoundingClientRect()
  return box.width>=90&&box.height>=28
}
const elementOf=(node:Node|null|undefined)=>node instanceof Element?node:node?.parentElement

export function bindCodeTools(root:HTMLElement,languageWriter?:HeaderLanguageWriter){
  const tools=document.createElement('div');tools.id='lmd-code-tools';tools.hidden=true
  const copy=document.createElement('button');copy.type='button';copy.title='复制代码'
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
  icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor')
  icon.setAttribute('stroke-width','1.7');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');icon.setAttribute('aria-hidden','true')
  const path=document.createElementNS(icon.namespaceURI,'path');path.setAttribute('d','M16 16h3a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-9a2 2 0 0 0-2 2v3 M6 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z')
  icon.append(path)
  const caption=document.createElement('span');caption.textContent='复制'
  copy.append(icon,caption);tools.append(copy);document.body.append(tools)
  const language=headerLanguageControl(languageWriter,excludedLanguages,refresh)
  let current:HTMLElement|undefined
  let pointer:{x:number;y:number}|undefined
  let frame=0,feedback=0,copying=false

  function regular(code:HTMLElement|null):code is HTMLElement{
    if(!code||!root.contains(code)||code.querySelector('img,math,svg,canvas'))return false
    const tag=[...code.classList].find(cls=>cls.startsWith('language-'))?.slice(9).toLowerCase()
    return !tag||!excludedLanguages.has(tag)
  }
  function fence(el:Element|null|undefined){
    if(!el||!root.contains(el))return
    const wrap=el.closest<HTMLElement>('div[data-type="code-block"]')
    if(wrap&&wrap.closest('.vditor-wysiwyg,.vditor-ir'))return wrap
    const pre=el.closest('pre')
    if(pre?.closest('.vditor-preview')&&regular(pre.querySelector<HTMLElement>(':scope > code')))return pre
  }
  function surfaces(owner:HTMLElement){
    if(!owner.isConnected||!root.contains(owner))return
    const direct=owner.matches('pre')
    const source=direct?null:owner.querySelector<HTMLElement>(sourceSelector)
    const preview=direct?owner.querySelector<HTMLElement>(':scope > code'):owner.querySelector<HTMLElement>(previewSelector)
    // Always use the source where it is editable/paired. IR can display a
    // preview and source at once; the painted text may be one input behind.
    const body=visible(source)?source:visible(preview)?preview:null
    const literal=source||preview
    if(regular(body)&&regular(literal))return {body,literal}
  }
  function focused(){
    const selection=document.getSelection(),owner=fence(elementOf(selection?.focusNode))
    if(!owner||owner.matches('pre')||owner!==fence(elementOf(selection?.anchorNode)))return
    const source=owner.querySelector<HTMLElement>(sourceSelector)
    const active=document.activeElement
    if(!visible(source)||!source.isContentEditable||root.classList.contains('locked')||
      document.documentElement.dataset.reading==='yes'||!active||
      (!source.closest('.vditor-reset')?.contains(active)&&!active.closest('[data-lmd-title="代码块设置"]')))return
    return owner
  }
  function clearFeedback(){clearTimeout(feedback);feedback=0;caption.textContent='复制'}
  function hide(){if(current)clearFeedback();current=undefined;tools.hidden=true;language.hide()}
  function update(){
    frame=0
    if(copying)return
    const hit=pointer&&document.elementFromPoint(pointer.x,pointer.y)
    const hovered=hit&&(tools.contains(hit)||language.label.contains(hit))?current:fence(hit)
    const owner=(language.focused()?current:undefined)||hovered||(tools.contains(document.activeElement)?current:undefined)||focused()
    const active=owner&&surfaces(owner)
    if(!owner||!active)return hide()
    const box=active.body.getBoundingClientRect()
    const pane=active.body.closest<HTMLElement>('.vditor-content')
    const scrollPane=active.body.closest<HTMLElement>('.vditor-preview,.vditor-ir > .vditor-reset,.vditor-wysiwyg > .vditor-reset')
    const content=pane?.getBoundingClientRect(),clip=scrollPane?.getBoundingClientRect()
    const top=box.top+8,left=Math.max(box.left,clip?.left??0,0),right=Math.min(box.right,clip?.right??innerWidth,innerWidth)
    // Never pin the control over actual code text when its header has
    // scrolled away; never overlay the wrapping editor toolbar.
    const minTop=Math.max(0,content?.top??0,clip?.top??0)
    const maxBottom=Math.min(innerHeight,content?.bottom??innerHeight,clip?.bottom??innerHeight,box.bottom)
    if(!active.body.hasAttribute('data-localmd-language')||right-left<100||top<minTop||top+28>maxBottom)return hide()
    if(current!==owner){clearFeedback();current=owner}
    tools.hidden=false
    tools.style.left=Math.max(left+4,right-tools.offsetWidth-8)+'px'
    tools.style.top=top+'px'
    language.show(owner,active.body,box,left,right)
  }
  function refresh(){if(!frame)frame=requestAnimationFrame(update)}
  function reset(){pointer=undefined;cancelAnimationFrame(frame);frame=0;hide()}
  // DOM target transitions, scrolling, renderer updates and focus changes
  // invalidate the overlay. Travel within an unchanged target does not.
  // Still remember the latest point for geometry changes, and hit-test
  // during mouse/pen drag because pointer capture can mask target changes.
  const pointerAt=(e:PointerEvent)=>{
    const changed=!pointer||e.type==='pointerover'
    pointer={x:e.clientX,y:e.clientY}
    if(changed||e.buttons!==0)refresh()
  }
  document.addEventListener('pointerover',pointerAt)
  document.addEventListener('pointermove',pointerAt)
  document.addEventListener('pointerout',e=>{if(!e.relatedTarget){pointer=undefined;refresh()}})
  document.addEventListener('selectionchange',refresh)
  document.addEventListener('focusin',refresh)
  document.addEventListener('focusout',refresh)
  root.addEventListener('input',refresh)
  window.addEventListener('scroll',refresh,true)
  window.addEventListener('resize',refresh)
  window.addEventListener('localmd:document-layout',refresh)
  // Focus may go to the host window or change tabs. No stale floating action.
  window.addEventListener('blur',()=>{if(!copying)reset()})
  copy.addEventListener('mousedown',e=>e.preventDefault())
  copy.addEventListener('click',()=>{
    const owner=current,active=owner&&surfaces(owner)
    if(!owner||!active)return hide()
    const code=active.literal.textContent||''
    const selection=document.getSelection(),anchor=selection?.anchorNode,focus=selection?.focusNode
    const a=selection?.anchorOffset??0,b=selection?.focusOffset??0
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null
    const input=previous instanceof HTMLTextAreaElement||previous instanceof HTMLInputElement?previous:null
    const inputRange=input?[input.selectionStart,input.selectionEnd,input.selectionDirection] as const:null
    let ok=false
    copying=true
    // Don't move focus out of a live rich-code editor, especially IR: its
    // blur handler collapses the source and restores the painted preview.
    // Native copy is still initiated by the user's trusted button click;
    // supply the exact fence body on that copy event before editor handlers.
    const editorOwner=fence(elementOf(anchor))
    const live=editorOwner?.querySelector<HTMLElement>(sourceSelector)
    const insideLive=visible(live??null)&&!!previous&&live!.contains(focus??null)&&live!.contains(anchor??null)&&
      !!live!.closest('.vditor-reset')?.contains(previous)
    if(insideLive&&selection){
      const provide=(e:ClipboardEvent)=>{
        if(!e.clipboardData)return
        e.clipboardData.setData('text/plain',code);e.preventDefault();e.stopImmediatePropagation();ok=true
      }
      document.addEventListener('copy',provide,true)
      try{
        // Chromium requires a copyable selection on some document states.
        // Keep it inside the original editor, with no focus or DOM mutation.
        const range=document.createRange();range.selectNodeContents(live!)
        selection.removeAllRanges();selection.addRange(range)
        ok=document.execCommand('copy')&&ok
      }catch{/* unavailable in some browser configurations */}
      finally{document.removeEventListener('copy',provide,true)}
    }else{
      const buffer=document.createElement('textarea');buffer.value=code;buffer.className='lmd-copy-buffer'
      buffer.setAttribute('aria-label','代码复制缓冲区');buffer.tabIndex=-1
      try{document.body.append(buffer);buffer.select();ok=document.execCommand('copy')}
      catch{/* Clipboard denied by browser policy. */}
      finally{
        buffer.remove()
        if(previous?.isConnected)previous.focus({preventScroll:true})
        if(inputRange&&input?.isConnected&&inputRange[0]!==null&&inputRange[1]!==null)
          input.setSelectionRange(inputRange[0],inputRange[1],inputRange[2]??undefined)
      }
    }
    // setBaseAndExtent retains a backwards selection, unlike addRange.
    if(selection&&anchor?.isConnected&&focus?.isConnected&&!input)
      try{selection.setBaseAndExtent(anchor,a,focus,b)}catch{/* The old range was removed while copying. */}
    copying=false
    clearFeedback();caption.textContent=ok?'已复制':'无法复制'
    feedback=window.setTimeout(()=>{clearFeedback();refresh()},1800);refresh()
  })
  window.addEventListener('pagehide',reset)
  return {refresh,reset}
}
