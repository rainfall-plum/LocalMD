import {standaloneImageAttr} from './standalone-images'

const block='p['+standaloneImageAttr+']'
const blank=/^[\u200b\r\n]*$/
const element=(node:Node|null)=>node instanceof Element?node:node?.parentElement
const adjacent=(p:Element,back:boolean)=>back?p.previousElementSibling:p.nextElementSibling
function setRange(range:Range){
  const sel=document.getSelection()
  if(!sel)return
  sel.removeAllRanges();sel.addRange(range)
}
function exactImage(image:HTMLImageElement){
  const sel=document.getSelection()
  if(!sel||sel.rangeCount!==1||sel.isCollapsed)return false
  const r=sel.getRangeAt(0),p=image.parentNode
  return r.startContainer===p&&r.endContainer===p&&r.endOffset===r.startOffset+1&&p?.childNodes[r.startOffset]===image
}
function atEdge(range:Range,p:Element,back:boolean){
  const part=document.createRange();part.selectNodeContents(p)
  if(back)part.setEnd(range.startContainer,range.startOffset)
  else part.setStart(range.startContainer,range.startOffset)
  // Do not treat an inline image or other atomic inline as an empty string.
  const content=part.cloneContents()
  return blank.test(content.textContent||'')&&!content.querySelector('img,input,code,svg,[contenteditable=false]')
}
function focusBeside(p:Element,end:boolean){
  const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT)
  let text=walker.nextNode()
  if(end&&text){let next:Node|null;while((next=walker.nextNode()))text=next}
  const range=document.createRange()
  if(text){const value=text.textContent||'';range.setStart(text,end?value.replace(/[\u200b\r\n]+$/,'').length:0)}
  else range.setStart(p,0)
  range.collapse(true);setRange(range)
}

// Only an image-only WYS paragraph is a block. Mixed text, linked pictures,
// modifier-based/range selection and other modes retain native editing.
export function bindStandaloneImageSelection(getPane:()=>HTMLElement|undefined,commitDeletion:(mutate:()=>void)=>void){
  // Selection paint is outside of contenteditable; in particular it cannot
  // pollute a pending Vditor undo snapshot or its Markdown conversion.
  const overlay=document.createElement('div')
  overlay.id='lmd-image-selection'
  overlay.setAttribute('aria-hidden','true')
  overlay.hidden=true
  document.body.append(overlay)
  let selected:HTMLImageElement|null=null
  let held=''
  let pointerStart:{x:number;y:number}|undefined
  let paintFrame=0
  const sizes=new ResizeObserver(schedulePaint)
  function clear(){
    selected=null
    overlay.hidden=true
    sizes.disconnect()
  }
  function paint(){
    paintFrame=0
    const pane=getPane()
    if(!pane||!selected||!pane.contains(selected)||!exactImage(selected)){clear();return}
    const a=selected.getBoundingClientRect(),b=pane.getBoundingClientRect(),ring=2
    // The editor is a scroller. Clip the visual ring rather than painting
    // over the pinned toolbar or outside its viewport on narrow windows.
    const left=a.left-ring,right=a.right+ring,top=a.top-ring,bottom=a.bottom+ring
    const cropLeft=Math.max(0,Math.max(0,b.left)-left),cropRight=Math.max(0,right-Math.min(innerWidth,b.right))
    const cropTop=Math.max(0,Math.max(0,b.top)-top),cropBottom=Math.max(0,bottom-Math.min(innerHeight,b.bottom))
    if(!a.width||!a.height||cropLeft+cropRight>=right-left||cropTop+cropBottom>=bottom-top){overlay.hidden=true;return}
    Object.assign(overlay.style,{left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px',
      clipPath:'inset('+[cropTop,cropRight,cropBottom,cropLeft].map(n=>n+'px').join(' ')+')'})
    overlay.hidden=false
  }
  function schedulePaint(){
    if(selected&&!paintFrame)paintFrame=requestAnimationFrame(paint)
  }
  window.addEventListener('scroll',schedulePaint,true)
  window.addEventListener('resize',schedulePaint)

  function around(p:Element,back:boolean){
    let other=adjacent(p,back)
    while(other?.matches(block))other=adjacent(other,back)
    if(!other?.matches('p,h1,h2,h3,h4,h5,h6')||other.querySelector('img,input,[contenteditable=false]'))return false
    focusBeside(other,back);return true
  }
  function validate(){if(selected&&(!getPane()?.contains(selected)||!exactImage(selected)))clear();else schedulePaint()}
  document.addEventListener('selectionchange',validate)
  window.addEventListener('pointerdown',e=>{
    pointerStart=e.isPrimary&&e.button===0?{x:e.clientX,y:e.clientY}:undefined
    if(e.target!==selected)clear()
  },true)
  window.addEventListener('click',e=>{
    const from=pointerStart;pointerStart=undefined
    if(from&&Math.hypot(e.clientX-from.x,e.clientY-from.y)>5)return
    const pane=getPane(),target=e.target
    if(!pane||!(target instanceof Element)||!pane.contains(target)||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return
    let image=target instanceof HTMLImageElement?target:null
    if(!image&&target.matches(block)){
      const child=target.querySelector<HTMLImageElement>(':scope > img[data-lmd-src]')
      // A click in the unused space to the right must not put the insertion
      // caret after an atomic picture. Preserve normal left-margin editing.
      if(!child||e.clientX<child.getBoundingClientRect().right)return
      if(around(target,false)||around(target,true))return
      image=child
    }
    if(!image?.matches(block+' > img[data-lmd-src]'))return
    // Keep the standard image-properties click and double-click viewer; only
    // replace the stale browser Selection, not the editable media element.
    pane.focus({preventScroll:true})
    const range=document.createRange();range.selectNode(image);setRange(range)
    selected=image;sizes.observe(pane);sizes.observe(image);paint()
  },true)
  function boundary(pane:HTMLElement,key:string){
    const sel=document.getSelection()
    if(!sel||!sel.isCollapsed||sel.rangeCount!==1)return false
    const range=sel.getRangeAt(0),p=element(range.startContainer)?.closest('p')
    if(!p||!pane.contains(p)||p.closest('[contenteditable=false]'))return false
    if(p.matches(block)){around(p,key==='Backspace')||around(p,key!=='Backspace');return true}
    let back=key==='Backspace',img=adjacent(p,back)
    // A Delete pressed on the empty line BELOW a picture also crosses to
    // the line above. It does not consume any text further below the picture.
    if(!back&&(!img||!img.matches(block))&&blank.test(p.textContent||'')&&!p.querySelector('img,input,code,svg,[contenteditable=false]')){
      back=true;img=adjacent(p,true)
    }
    if(!img?.matches(block)||!atEdge(range,p,back))return false
    // Consecutive images are atomic; do not cross structural containers.
    around(img,back)
    return true
  }
  window.addEventListener('keydown',e=>{
    const pane=getPane()
    if(!pane||!e.cancelable||e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||
       !(e.target instanceof Node)||!pane.contains(e.target))return
    if(selected&&pane.contains(selected)&&exactImage(selected)&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
      const p=selected.parentElement!
      if(around(p,e.key==='ArrowLeft'||e.key==='ArrowUp'))clear()
      e.preventDefault();e.stopImmediatePropagation();return
    }
    if(e.key!=='Delete'&&e.key!=='Backspace')return
    if(e.repeat&&held===e.key){e.preventDefault();e.stopImmediatePropagation();return}
    if(selected&&pane.contains(selected)&&exactImage(selected)){
      // A synthetic native Delete reparses the following P: for a picture
      // followed by A\nB\nC Chromium/Vditor may split it into A | B\nC.
      // This command owns exactly the clicked image block, not adjacent text.
      const p=selected.parentElement!,parent=p.parentElement!
      clear();e.preventDefault();e.stopImmediatePropagation();held=e.key
      commitDeletion(()=>{
        if(parent.children.length===1){
          // Keep the only block editable, including inside a quote/list.
          p.removeAttribute(standaloneImageAttr)
          p.replaceChildren(document.createTextNode('\u200b'))
          focusBeside(p,true)
          return
        }
        // The Markdown serializer already treats a sole BR in an image-
        // adjacent blank P as a caret placeholder, not an authored break.
        // Once the image disappears that rule no longer identifies it;
        // retain the existing blank P using the equivalent ZWSP placeholder.
        for(const neighbor of [p.previousElementSibling,p.nextElementSibling]){
          if(neighbor?.matches('p[data-block="0"]')&&neighbor.childNodes.length===1&&neighbor.firstElementChild?.matches('br'))
            neighbor.replaceChildren(document.createTextNode('\u200b'))
        }
        // Resolve a natural caret while the sibling links are available.
        // Consecutive image blocks stay atomic. With only structural
        // neighbors, retain the collapsed boundary instead of adding a P.
        if(!around(p,false)&&!around(p,true)){
          const range=document.createRange();range.setStartBefore(p);range.collapse(true);setRange(range)
        }
        p.remove()
      });return
    }
    clear()
    if(boundary(pane,e.key)){e.preventDefault();e.stopImmediatePropagation();held=e.key}
  },true)
  window.addEventListener('keyup',e=>{
    if(e.key===held){held='';e.preventDefault();e.stopImmediatePropagation()}
  },true)
  window.addEventListener('blur',()=>{held='';clear()})
}
