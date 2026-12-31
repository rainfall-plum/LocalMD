// A bounded visual snapshot at the start of a drag, not another editable
// document. Keep measured CSS-pixel geometry frozen until dragend. Only
// the outer viewport crop and pointer offset may change while dragging.
const tags=new Set('p h1 h2 h3 h4 h5 h6 div span ul ol li pre code blockquote table thead tbody tfoot tr th td strong em b i s strike del mark small sub sup hr br wbr'.split(' '))
const imageSrc=(src:string)=>src.startsWith('blob:')||/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)&&src.length<200000
// Whitelist only resolved, non-resource properties. In particular do not
// clone style attributes, background-image, list-style-image, URLs, ids,
// custom classes, event handlers, or live editing/interactive elements.
const properties=[
  'display','box-sizing','width','height','min-width','min-height','max-width','max-height',
  'margin-top','margin-right','margin-bottom','margin-left','padding-top','padding-right','padding-bottom','padding-left',
  'border-top-width','border-top-style','border-top-color','border-right-width','border-right-style','border-right-color',
  'border-bottom-width','border-bottom-style','border-bottom-color','border-left-width','border-left-style','border-left-color',
  'border-top-left-radius','border-top-right-radius','border-bottom-left-radius','border-bottom-right-radius',
  'background-color','color','opacity','visibility','color-scheme',
  'font-family','font-size','font-weight','font-style','font-stretch','font-variant','font-variant-ligatures',
  'font-variant-numeric','font-feature-settings','font-variation-settings','font-kerning','line-height',
  'white-space','white-space-collapse','text-wrap-mode','text-wrap-style','word-break','overflow-wrap','hyphens','tab-size',
  'letter-spacing','word-spacing','text-align','text-align-last','text-indent','text-transform','text-rendering',
  'text-decoration-line','text-decoration-style','text-decoration-color','text-decoration-thickness','text-underline-offset',
  'text-emphasis-style','text-emphasis-color','vertical-align','direction','unicode-bidi','writing-mode',
  'list-style-type','list-style-position','border-collapse','border-spacing','table-layout','caption-side',
  'overflow-x','overflow-y','float','clear','flex-grow','flex-shrink','flex-basis','flex-direction','flex-wrap',
  'justify-content','justify-items','justify-self','align-content','align-items','align-self','row-gap','column-gap',
] as const
function styleFrom(to:HTMLElement,style:CSSStyleDeclaration){
  for(const property of properties){
    const value=style.getPropertyValue(property)
    if(value)to.style.setProperty(property,value)
  }
  // Preserve ordinary relative positioning, but never let an element in a
  // replica acquire viewport-fixed paint or a new interactive stacking layer.
  if(style.position==='relative'){to.style.position='relative';to.style.top=style.top;to.style.left=style.left;to.style.right=style.right;to.style.bottom=style.bottom}
}
function outerLeft(node:Element){
  const pane=node.closest('.vditor-reset')
  let top=node
  while(pane&&top.parentElement&&top.parentElement!==pane)top=top.parentElement
  return top.getBoundingClientRect().left
}
function listStart(li:HTMLLIElement,list:HTMLOListElement){
  let count=list.hasAttribute('start')?list.start:list.reversed?list.children.length:1
  for(const item of list.children){
    if(item instanceof HTMLLIElement&&item.hasAttribute('value'))count=item.value
    if(item===li)return count
    count+=list.reversed?-1:1
  }
  return count
}
function boxSize(node:HTMLElement,rect:DOMRect){
  node.style.boxSizing='border-box'
  node.style.width=rect.width+'px';node.style.height=rect.height+'px'
  node.style.minWidth='0';node.style.minHeight='0';node.style.maxWidth='none';node.style.maxHeight='none'
}
export function createBlockDragGhost(){
  const ghost=document.createElement('div'),scene=document.createElement('div'),canvas=document.createElement('canvas')
  ghost.className='lmd-block-drag-ghost';ghost.hidden=true
  scene.className='lmd-block-drag-scene'
  ghost.style.top=ghost.style.left=scene.style.top='0px'
  ghost.setAttribute('aria-hidden','true');ghost.inert=true
  canvas.width=canvas.height=1
  ghost.append(scene);document.body.append(ghost)
  let shown=false,originalWidth=0,originalHeight=0,grabOffsetY=0,lastX=0,lastY=0,lastW=0
  function clear(){
    shown=false;ghost.hidden=true;scene.replaceChildren()
    originalWidth=originalHeight=grabOffsetY=lastW=0;ghost.removeAttribute('data-lmd-clipped')
  }
  function show(roots:readonly Element[],fallback:string,data:DataTransfer,gripY?:number){
    clear()
    const visual=roots.flatMap(root=>{
      if(!(root instanceof HTMLElement))return []
      const rect=root.getBoundingClientRect()
      return rect.width>0&&rect.height>0?[{root,rect}]:[]
    })
    const left=visual.length?Math.min(...visual.map(x=>Math.min(outerLeft(x.root),x.rect.left))):0
    const top=visual.length?Math.min(...visual.map(x=>x.rect.top)):0
    originalWidth=visual.length?Math.max(...visual.map(x=>x.rect.right))-left:Math.min(innerWidth-20,720)
    originalHeight=visual.length?Math.max(...visual.map(x=>x.rect.bottom))-top:0
    // The source model already has its own input budgets. This smaller
    // presentation budget limits DOM work; an oversized snapshot is clipped,
    // never reparsed or shrunk by changing its text's available width.
    let nodes=0,chars=0,clipped=false
    const exhausted=()=>nodes>=1000||chars>=14000
    const scrolls:{node:HTMLElement;x:number;y:number}[]=[]
    function pseudo(node:HTMLElement,side:'::before'|'::after'){
      const style=getComputedStyle(node,side),content=style.content
      // This safely preserves rendered literal pseudo labels, such as the
      // language line at a code block's top. Never recreate CSS url() images.
      if(style.display==='none'||style.visibility==='hidden'||!/^["'].*["']$/s.test(content)||!content.slice(1,-1))return
      const text=content.slice(1,-1).replace(/\\(["'\\])/g,'$1')
      if(!text||exhausted())return
      const span=document.createElement('span');styleFrom(span,style)
      span.textContent=text.slice(0,256)
      return span
    }
    function copy(node:Node):Node|undefined {
      if(exhausted()){clipped=true;return}
      ++nodes
      if(node.nodeType===Node.TEXT_NODE){
        const text=node.textContent??''
        const cut=text.slice(0,14000-chars);chars+=cut.length;clipped ||= cut.length<text.length
        // Keep zero-width characters and explicit WBRs: stripping them may
        // change the source's wrapped lines or the measured inline offsets.
        return document.createTextNode(cut)
      }
      if(!(node instanceof HTMLElement)||node.hidden||node.matches('button,textarea,select,script,style,iframe,object,embed'))return
      const style=getComputedStyle(node)
      if(style.display==='none')return
      if(node instanceof HTMLInputElement){
        if(node.type!=='checkbox')return
        const mark=document.createElement('span'),rect=node.getBoundingClientRect()
        mark.className='lmd-ghost-checkbox';mark.toggleAttribute('data-checked',node.checked)
        styleFrom(mark,style);boxSize(mark,rect);mark.style.display='inline-block'
        return mark
      }
      if(node instanceof HTMLImageElement){
        const rect=node.getBoundingClientRect()
        if(!imageSrc(node.currentSrc)||!node.complete){
          const gap=document.createElement('span');styleFrom(gap,style);boxSize(gap,rect)
          if(style.display==='inline')gap.style.display='inline-block'
          gap.className='lmd-ghost-unavailable-image';return gap
        }
        const image=document.createElement('img');image.src=node.currentSrc;image.alt=node.alt.slice(0,100)
        styleFrom(image,style);boxSize(image,rect);image.style.objectFit=style.objectFit;image.style.objectPosition=style.objectPosition
        return image
      }
      const tag=node.tagName.toLowerCase(),clone=document.createElement(tags.has(tag)?tag:'span')
      styleFrom(clone,style)
      if(tag==='ol'&&node instanceof HTMLOListElement&&clone instanceof HTMLOListElement){
        clone.start=node.hasAttribute('start')?node.start:node.reversed?node.children.length:1;clone.reversed=node.reversed
      }
      if(tag==='li'&&node instanceof HTMLLIElement&&clone instanceof HTMLLIElement){
        if(node.hasAttribute('value'))clone.value=node.value
        const marker=getComputedStyle(node,'::marker')
        clone.style.setProperty('--lmd-ghost-marker-color',marker.color)
        clone.style.setProperty('--lmd-ghost-marker-size',marker.fontSize)
        clone.style.setProperty('--lmd-ghost-marker-weight',marker.fontWeight)
        if(node.hasAttribute('data-lmd-fold'))clone.className='lmd-ghost-fold'
      }
      if(node instanceof HTMLTableCellElement&&clone instanceof HTMLTableCellElement){
        clone.colSpan=node.colSpan;clone.rowSpan=node.rowSpan
      }
      if(node.scrollLeft||node.scrollTop)scrolls.push({node:clone,x:node.scrollLeft,y:node.scrollTop})
      const before=pseudo(node,'::before');if(before)clone.append(before)
      for(const child of node.childNodes){const c=copy(child);if(c)clone.append(c);if(exhausted()){clipped=true;break}}
      const after=pseudo(node,'::after');if(after)clone.append(after)
      return clone
    }
    for(const {root,rect} of visual){
      const cloned=copy(root);if(!(cloned instanceof HTMLElement))continue
      // Arrange independent roots by measured source border boxes. Margins
      // between blocks are already included in their original Y positions.
      boxSize(cloned,rect)
      Object.assign(cloned.style,{position:'absolute',margin:'0',left:(rect.left-left)+'px',top:(rect.top-top)+'px',right:'auto',bottom:'auto'})
      if(root instanceof HTMLLIElement&&root.parentElement?.matches('ul,ol')){
        const parent=root.parentElement,wrap=document.createElement(parent.tagName.toLowerCase()) as HTMLUListElement|HTMLOListElement
        const style=getComputedStyle(parent)
        styleFrom(wrap,style)
        if(wrap instanceof HTMLOListElement&&parent instanceof HTMLOListElement)wrap.start=listStart(root,parent)
        Object.assign(wrap.style,{position:'absolute',inset:'0',width:originalWidth+'px',height:originalHeight+'px',padding:'0',margin:'0',border:'0',background:'transparent',overflow:'visible'})
        wrap.append(cloned);scene.append(wrap)
      }else scene.append(cloned)
      if(exhausted()){clipped=true;break}
    }
    if(!visual.length||!scene.childElementCount){
      scene.replaceChildren()
      const pre=document.createElement('pre');pre.className='lmd-block-drag-source';pre.textContent=fallback.slice(0,14000);scene.append(pre)
      clipped ||= fallback.length>14000
    }
    scene.style.width=Math.max(1,originalWidth)+'px'
    scene.style.height=originalHeight>0?originalHeight+'px':'auto'
    // Restore measured code/table viewport scroll only after the static
    // subtree is laid out; leave the original scroll and selection alone.
    ghost.hidden=false
    for(const {node,x,y} of scrolls){node.scrollLeft=x;node.scrollTop=y}
    if(!originalHeight)originalHeight=scene.getBoundingClientRect().height
    scene.style.height=Math.max(1,originalHeight)+'px'
    // Preserve where the pointer actually grabbed the block in source
    // coordinates. In a long scrolled block the handle is clamped to a
    // visible line, so the offset can be far below its true leading edge.
    // A block-panel row is not located beside its original block; anchor
    // that fallback to the first line instead of its unrelated page Y.
    const leading=visual[0]?.root
    const lineHeight=leading?parseFloat(getComputedStyle(leading).lineHeight):NaN
    const fallbackY=Math.min(originalHeight/2,Number.isFinite(lineHeight)&&lineHeight>0?lineHeight/2:13)
    const measured=gripY===undefined?NaN:gripY-top
    grabOffsetY=visual.length&&Number.isFinite(measured)&&measured>=-2&&measured<=originalHeight+24?measured:fallbackY
    ghost.toggleAttribute('data-lmd-clipped',clipped)
    // Suppress the browser's native grip-only image. The pointer-transparent
    // in-iframe replica is the only visual feedback other than the blue line.
    try{data.setDragImage(canvas,0,0)}catch{}
    shown=true
  }
  function move(x:number,y:number){
    if(!shown)return
    lastX=x;lastY=y
    if(x<0||x>=innerWidth||y<0||y>=innerHeight){ghost.hidden=true;return}
    if(ghost.hidden)ghost.hidden=false
    // A crop window, not a responsive layout. The absolute child scene
    // always has its original width and height, including after resize.
    if(lastW!==innerWidth){
      lastW=innerWidth
      ghost.style.width=Math.max(1,Math.min(originalWidth+10,innerWidth-8))+'px'
    }
    const w=Math.max(1,Math.min(originalWidth+10,innerWidth-8))
    // Match the pointer's measured start offset, not an arbitrary gap
    // below it. At either vertical edge clip surplus content; moving the
    // entire replica to make it fit would detach it from the grab line.
    const sceneY=y-grabOffsetY
    const cropTop=Math.max(0,sceneY-5)
    const cropBottom=Math.min(innerHeight,sceneY+originalHeight+5)
    if(cropBottom<=cropTop){ghost.hidden=true;return}
    // Translate the already laid out replica. In the middle of the viewport
    // neither crop height nor the child's offset changes between movements.
    // Read/write inline values only; do not force style/layout in this path.
    const left=Math.max(4,Math.min(x+16,innerWidth-w-4))
    ghost.style.transform='translate3d('+left+'px,'+cropTop+'px,0)'
    const height=(cropBottom-cropTop)+'px',offset='translateY('+(sceneY-cropTop)+'px)'
    if(ghost.style.height!==height)ghost.style.height=height
    if(scene.style.transform!==offset)scene.style.transform=offset
  }
  function leave(){ghost.hidden=true}
  function resize(){if(shown)move(lastX,lastY)}
  return {clear,show,move,leave,resize}
}
