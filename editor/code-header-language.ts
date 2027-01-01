import {languagePicker,syncNativeLanguagePicker} from './code-languages'

export type HeaderLanguageWriter={
  available:()=>boolean
  change:(owner:HTMLElement,from:string,to:string)=>boolean
}
const key=(el:Element)=>[...el.classList].filter(c=>c.startsWith('language-'))
const ordinary=(tag:string)=>/^[A-Za-z0-9_+#.-]{0,64}$/.test(tag)
export function planFenceLanguage(owner:HTMLElement,pane:HTMLElement,ir:boolean,from:string,to:string){
  if(!ordinary(to)||!ordinary(from)||from===to||!pane.isContentEditable||!pane.contains(owner)||
    !owner.matches('div[data-type="code-block"]'))return
  const code=owner.querySelector<HTMLElement>(ir?':scope > pre.vditor-ir__marker--pre > code':':scope > pre.vditor-wysiwyg__pre > code')
  const preview=owner.querySelector<HTMLElement>(ir?':scope > pre.vditor-ir__preview > code':':scope > pre.vditor-wysiwyg__preview > code')
  const info=ir?owner.querySelector<HTMLElement>(':scope > span.vditor-ir__marker--info[data-type="code-block-info"]'):null
  if(!code?.isContentEditable||!preview||key(code).join(' ')!==(from?'language-'+from:'')||
    (ir&&(!info||info.textContent?.replace(/^\u200b/,'')!==from)))return
  return ()=>{
    // Only the info string changes. Never spin/recreate the source block or
    // serialize highlighted spans back into the live selection/code body.
    if(info)info.textContent='\u200b'+to
    for(const el of [code,preview]){
      for(const c of key(el))el.classList.remove(c)
      if(to)el.classList.add('language-'+to)
    }
    // A preview may lag behind a live edit; render from the exact live CODE.
    if(preview.textContent!==code.textContent)preview.textContent=code.textContent
    syncNativeLanguagePicker(owner)
  }
}

export function headerLanguageControl(writer:HeaderLanguageWriter|undefined,excluded:Set<string>,refresh:()=>void){
  const label=document.createElement('div');label.id='lmd-fence-language';label.hidden=true
  const input=document.createElement('input');input.type='hidden';label.append(input);document.body.append(label)
  let owner:HTMLElement|undefined,source:HTMLElement|undefined,old:string|undefined
  let selection:{anchor:Node;focus:Node;a:number;b:number}|undefined
  function remember(){
    const s=getSelection()
    if(s?.anchorNode&&s.focusNode&&source?.contains(s.anchorNode)&&source.contains(s.focusNode))
      selection={anchor:s.anchorNode,focus:s.focusNode,a:s.anchorOffset,b:s.focusOffset}
  }
  function restore(){
    if(!selection||!source?.isConnected||!source.isContentEditable||!source.contains(selection.anchor)||!source.contains(selection.focus))return
    const {anchor,focus,a,b}=selection
    source.closest<HTMLElement>('.vditor-reset')?.focus({preventScroll:true})
    // The upstream IR blur handler collapses this exact code marker when
    // focus enters the chooser. Restore that visual state before the Range,
    // otherwise Chrome keeps offsets in invisible source and displays no
    // selection/caret. Preserve direction (native setBaseAndExtent).
    if(owner?.classList.contains('vditor-ir__node')){
      owner.classList.add('vditor-ir__node--expand')
      owner.classList.remove('vditor-ir__node--hidden')
    }
    try{getSelection()?.setBaseAndExtent(anchor,a,focus,b)}catch{/* a concurrent edit invalidated the caret */}
  }
  const focused=()=>label.contains(document.activeElement)
  const picker=languagePicker(input,undefined,{
    allowed:tag=>ordinary(tag)&&!excluded.has(tag.toLowerCase()),
    restore,
    choose:tag=>{
      const el=owner,from=old
      const ok=!!el&&from!==undefined&&!!writer?.available()&&writer.change(el,from,tag)
      refresh();return ok
    }
  })!
  label.addEventListener('pointerdown',remember,true)
  function hide(){label.hidden=true;owner=undefined;source=undefined;old=undefined;selection=undefined;picker.reset()}
  return {
    label,hide,focused,
    show(el:HTMLElement,body:HTMLElement,box:DOMRect,left:number,right:number){
      if(!writer?.available())return hide()
      const live=el.querySelector<HTMLElement>(':scope > :is(.vditor-wysiwyg__pre,.vditor-ir__marker--pre) > code')
      // While the menu owns focus the original source may temporarily yield
      // to its preview. Never transfer this menu to another hovered fence.
      if(!live?.isContentEditable||(!body.isContentEditable&&!(owner===el&&focused())))return hide()
      const tag=key(live).join(' ').replace(/^language-/,'')
      if(!ordinary(tag))return hide()
      if(owner!==el||source!==live||old!==tag){
        picker.reset();owner=el;source=live;old=tag;selection=undefined
        label.dataset.localmdLanguage=tag;picker.setValue(tag)
      }
      remember()
      const style=getComputedStyle(body)
      // Match the copy button's top edge and mask the static language text.
      // The 7px offset is the transparent border plus 6px button inset.
      const x=Math.max(left+2,box.left+parseFloat(style.paddingLeft)-7)+'px',y=box.top+8+'px'
      if(label.style.left!==x||label.style.top!==y){
        label.style.left=x;label.style.top=y
        picker.reposition()
      }
      label.style.maxWidth=Math.max(28,right-left-88)+'px'
      label.hidden=false
    },
  }
}
