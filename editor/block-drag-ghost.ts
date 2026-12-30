// Bounded, inert visual replica of the exact hovered block/subtree. Never
// attach a cloned editor or a live input to another editable surface.
const tags=new Set('p h1 h2 h3 h4 h5 h6 div span ul ol li pre code blockquote table thead tbody tfoot tr th td strong em b i s strike del mark small sub sup hr br'.split(' '))
const imageSrc=(src:string)=>src.startsWith('blob:')||/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(src)&&src.length<200000
export function createBlockDragGhost(){
  const ghost=document.createElement('div'),canvas=document.createElement('canvas')
  ghost.className='lmd-block-drag-ghost vditor-reset';ghost.hidden=true
  ghost.setAttribute('aria-hidden','true');ghost.inert=true
  canvas.width=canvas.height=1
  document.body.append(ghost)
  let shown=false,dimensions:{width:number;height:number;viewportW:number;viewportH:number}|undefined
  function clear(){shown=false;dimensions=undefined;ghost.hidden=true;ghost.replaceChildren()}
  function show(roots:readonly Element[],fallback:string,data:DataTransfer){
    clear()
    let nodes=0,chars=0,clipped=false
    const exhausted=()=>nodes>=360||chars>=2600
    function copy(node:Node):Node|undefined {
      if(exhausted()){clipped=true;return}
      ++nodes
      if(node.nodeType===Node.TEXT_NODE){
        const text=(node.textContent??'').replace(/\u200b/g,'')
        const cut=text.slice(0,2600-chars);chars+=cut.length;clipped ||= cut.length<text.length
        return document.createTextNode(cut)
      }
      if(!(node instanceof HTMLElement)||node.hidden||node.matches('wbr,[data-lmd-fold-token],.vditor-ir__marker:not(.vditor-ir__marker--pre),button,textarea,select,script,style,iframe,object,embed'))return
      if(getComputedStyle(node).display==='none')return
      if(node instanceof HTMLInputElement){
        if(node.type!=='checkbox')return
        const mark=document.createElement('span');mark.className='lmd-ghost-checkbox';mark.toggleAttribute('data-checked',node.checked);return mark
      }
      if(node instanceof HTMLImageElement){
        if(!imageSrc(node.currentSrc)||!node.complete){const p=document.createElement('span');p.textContent='[图片'+(node.alt?'：'+node.alt.slice(0,100):'')+']';return p}
        const image=document.createElement('img');image.src=node.currentSrc;image.alt=node.alt.slice(0,100)
        image.width=Math.min(node.clientWidth||node.naturalWidth,440);return image
      }
      const tag=node.tagName.toLowerCase(),clone=document.createElement(tags.has(tag)?tag:'span')
      if(tag==='ol'&&node instanceof HTMLOListElement&&clone instanceof HTMLOListElement){clone.start=node.start;clone.reversed=node.reversed}
      if(tag==='li'&&node instanceof HTMLLIElement&&clone instanceof HTMLLIElement&&node.hasAttribute('value'))clone.value=node.value
      if(tag==='ul'||tag==='ol'||tag==='li')clone.style.listStyleType=getComputedStyle(node).listStyleType
      if(node.matches('li.vditor-task'))clone.className='lmd-ghost-task'
      if(node.hasAttribute('data-lmd-fold'))clone.className='lmd-ghost-fold'
      // Source colors, links and class names are deliberately not copied.
      for(const child of node.childNodes){const c=copy(child);if(c)clone.append(c);if(exhausted()){clipped=true;break}}
      return clone
    }
    for(const root of roots){
      const cloned=copy(root);if(!cloned)continue
      // When a list item is moved independently, its actual label, checkbox
      // and descendants appear together with the correct parent marker.
      if(root instanceof HTMLLIElement&&root.parentElement?.matches('ul,ol')){
        const list=root.parentElement,wrap=document.createElement(list.tagName.toLowerCase()) as HTMLUListElement|HTMLOListElement
        wrap.style.listStyleType=getComputedStyle(list).listStyleType
        if(wrap instanceof HTMLOListElement&&list instanceof HTMLOListElement){
          wrap.start=list.start+Array.prototype.indexOf.call(list.children,root)*(list.reversed?-1:1)
          if(root.hasAttribute('value'))wrap.start=root.value
        }
        wrap.append(cloned);ghost.append(wrap)
      }else ghost.append(cloned)
      if(exhausted()){clipped=true;break}
    }
    if(!ghost.textContent?.trim()&&!ghost.querySelector('img,.lmd-ghost-checkbox')){
      ghost.replaceChildren();const p=document.createElement('pre');p.textContent=fallback.slice(0,2600);ghost.append(p);clipped ||= fallback.length>2600
    }
    if(clipped){const note=document.createElement('small');note.textContent='…';ghost.append(note)}
    // The visible element follows native dragover in the iframe. A 1×1
    // transparent canvas suppresses the browser's second, grip-only image.
    try{data.setDragImage(canvas,0,0)}catch{}
    shown=true
  }
  function move(x:number,y:number){
    if(!shown)return
    if(x<0||x>=innerWidth||y<0||y>=innerHeight){ghost.hidden=true;return}
    ghost.hidden=false
    if(!dimensions||dimensions.viewportW!==innerWidth||dimensions.viewportH!==innerHeight)dimensions={width:ghost.offsetWidth,height:ghost.offsetHeight,viewportW:innerWidth,viewportH:innerHeight}
    const {width:w,height:h}=dimensions
    ghost.style.left=Math.max(4,Math.min(x+16,innerWidth-w-4))+'px'
    ghost.style.top=Math.max(4,Math.min(y+16,innerHeight-h-4))+'px'
  }
  function leave(){ghost.hidden=true}
  return {clear,show,move,leave}
}
