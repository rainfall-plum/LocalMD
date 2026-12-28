// Only an actual copy of rendered, brokered images is handled here. Native
// markdown/source, properties, text, code, cut and drag keep their owners.
export type ImageCopyPart = string | {tag:string;end?:true} | {image:number;alt:string}
const paneSelector='.vditor-wysiwyg > .vditor-reset,.vditor-ir > .vditor-reset,.vditor-preview > .vditor-reset'
const tags=new Set('p br h1 h2 h3 h4 h5 h6 ul ol li strong b em i s del u code pre blockquote table thead tbody tr th td sub sup'.split(' '))
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const el=(n:Node|null)=>n instanceof Element?n:n?.parentElement
const maxText=8*1024*1024,maxBytes=64*1024*1024

export function bindRenderedImageCopy(root:HTMLElement,enabled:()=>boolean,
  lookup:(url:string)=>number|undefined,post:(data:unknown)=>void){
  let start:{x:number;y:number;target:EventTarget|null}|undefined
  let outstanding=false,clickedIR:HTMLImageElement|undefined
  window.addEventListener('keydown',e=>{if(e.key!=='Control'&&e.key!=='Meta'&&!((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'))clickedIR=undefined},true)
  window.addEventListener('pointerdown',e=>{clickedIR=undefined;start=e.button===0?{x:e.clientX,y:e.clientY,target:e.target}:undefined},true)
  window.addEventListener('click',e=>{
    const p=start;start=undefined
    if(!enabled()||!p||p.target!==e.target||Math.hypot(e.clientX-p.x,e.clientY-p.y)>5||e.button!==0||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey)return
    const image=e.target
    if(!(image instanceof HTMLImageElement)||!image.matches('img[data-lmd-src]')||!root.contains(image)||!image.closest(paneSelector)||image.closest('a'))return
    // WYS standalone blocks already select themselves. IR and preview images
    // otherwise leave the browser Selection on the previous text.
    if(image.closest('.vditor-ir__node[data-type="img"]')){clickedIR=image;return}
    const preview=image.closest<HTMLElement>('.vditor-preview > .vditor-reset');if(preview){preview.tabIndex=-1;preview.focus({preventScroll:true})}
    const r=document.createRange();r.selectNode(image)
    const sel=getSelection();sel?.removeAllRanges();sel?.addRange(r)
  },true)
  for(const name of ['cut','copy'] as const)window.addEventListener(name,e=>{
    if(!enabled()||!e.isTrusted)return
    if(outstanding){post({type:'cancelImageCopy'});outstanding=false}
    if(name!=='copy'||!e.clipboardData||!e.cancelable||el(document.activeElement)?.closest('input,textarea,select,[role=textbox]:not([contenteditable])'))return
    const s=getSelection()
    const viewer=document.querySelector('#lmd-zoom[open]'),photo=viewer?.querySelector<HTMLImageElement>('img')
    if(viewer?.contains(document.activeElement)&&photo&&(!s||s.isCollapsed||!viewer.contains(s.anchorNode))){
      const image=lookup(photo.src)
      if(image!==undefined){e.preventDefault();e.stopImmediatePropagation();e.clipboardData.setData('text/plain',photo.alt)
        post({type:'copyRenderedImages',parts:[{image,alt:photo.alt.slice(0,1024)}]});outstanding=true}
      return
    }
    if(!s||s.rangeCount!==1)return
    let r=s.getRangeAt(0)
    // Vditor intentionally selects its URL marker when the IR image is
    // clicked. Preserve that editing affordance, but copy the actual pixels
    // after an image click, never after a keyboard/drag selection of a URL.
    const marker=clickedIR?.parentElement?.querySelector('.vditor-ir__marker--link')
    if(clickedIR?.isConnected&&clickedIR.getClientRects().length&&marker&&
      (s.isCollapsed||r.intersectsNode(marker)&&(r.toString()===marker.textContent||!s.toString()))){
      r=document.createRange();r.selectNode(clickedIR)
    }
    if(r.collapsed)return
    const parent=el(r.commonAncestorContainer),pane=parent?.closest(paneSelector)
    if(!pane||!root.contains(pane)||!parent?.querySelector('img[data-lmd-src]'))return
    const frag=r.cloneContents()
    if(!frag.querySelector('img[data-lmd-src]'))return
    const parts:ImageCopyPart[]=[],plain:string[]=[]
    let images=0,failed=false
    function walk(node:Node){
      if(failed)return
      if(node instanceof Text){const t=node.data.replace(/\u200b/g,'');if(t){parts.push(t);plain.push(t)}return}
      if(!(node instanceof Element))return
      if(node.matches('script,style,button,input,textarea,[hidden],[aria-hidden=true],.vditor-ir__marker,.vditor-ir__marker--link,.vditor-ir__marker--info'))return
      if(node instanceof HTMLImageElement){
        const id=lookup(node.getAttribute('src')||'')
        if(id===undefined||!node.hasAttribute('data-lmd-src')||++images>32){failed=true;return}
        const alt=node.alt.slice(0,1024);parts.push({image:id,alt});plain.push(alt);return
      }
      const tag=node.localName,keep=tags.has(tag)
      if(keep)parts.push({tag})
      if(tag==='br')plain.push('\n')
      node.childNodes.forEach(walk)
      if(keep&&tag!=='br'){
        parts.push({tag,end:true})
        if(/^(p|h[1-6]|li|tr|pre|blockquote)$/.test(tag))plain.push('\n')
      }
    }
    frag.childNodes.forEach(walk)
    if(failed||!images){post({type:'error',message:'选区中的图片尚未载入或超出复制限制，未复制完整图文。'});return}
    // Keep a usable native fallback if the OS denies binary clipboard access.
    // Never put sandbox blob URLs, local paths or tokens into exported HTML.
    const text=plain.join('').replace(/\n$/,'')
    if(text.length>maxText||parts.length>100000){post({type:'error',message:'选区太大，请分段复制图片。'});return}
    e.preventDefault();e.stopImmediatePropagation()
    e.clipboardData.setData('text/plain',text)
    post({type:'copyRenderedImages',parts});outstanding=true
  },true)
}

function dataUrl(blob:Blob):Promise<string>{
  return new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result));reader.onerror=()=>no(reader.error);reader.readAsDataURL(blob)})
}
async function png(blob:Blob){
  if(blob.type==='image/png')return blob
  const bitmap=await createImageBitmap(blob)
  try{
    if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>40e6)throw Error('图片尺寸过大')
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height
    const ctx=canvas.getContext('2d');if(!ctx)throw Error('无法读取图像')
    ctx.drawImage(bitmap,0,0)
    return await new Promise<Blob>((ok,no)=>canvas.toBlob(v=>v?ok(v):no(Error('无法转换图像')),'image/png'))
  }finally{bitmap.close()}
}

// Host receives only whitelisted markup tokens and IDs of raster resources it
// has already returned to this document. No raw HTML, URLs or clipboard reads.
async function writeRenderedImages(input:unknown,resolve:(id:number)=>Blob|undefined,active:()=>boolean){
  if(!Array.isArray(input)||input.length>100000||!active())throw Error('复制请求已失效')
  if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')throw Error('此浏览器不支持复制图片')
  const pieces:(string|{id:number;alt:string})[]=[],plain:string[]=[],images=new Map<number,Blob>()
  let count=0,bytes=0,chars=0,hasText=false,only:Blob|undefined
  for(const v of input){
    if(typeof v==='string'){
      chars+=v.length;if(chars>maxText)throw Error('选区过大')
      if(v.trim())hasText=true;pieces.push(escape(v));plain.push(v)
    }else if(v&&typeof v.tag==='string'&&tags.has(v.tag)){
      pieces.push('<'+(v.end?'/':'')+v.tag+'>')
      if(v.tag==='br'||v.end&&/^(p|h[1-6]|li|tr|pre|blockquote)$/.test(v.tag))plain.push('\n')
    }else if(v&&Number.isSafeInteger(v.image)&&typeof v.alt==='string'&&v.alt.length<=1024){
      const blob=resolve(v.image)
      if(!blob||!/^image\/(png|webp|jpeg|gif)$/.test(blob.type)||!blob.size||++count>32||(bytes+=blob.size)>maxBytes)throw Error('图片不可用或选区过大')
      images.set(v.image,blob);only=blob;pieces.push({id:v.image,alt:escape(v.alt)});plain.push(v.alt)
    }else throw Error('无法复制此选区')
  }
  if(!count||!only)throw Error('没有可复制的图片')
  const check=<T,>(v:T)=>{if(!active())throw Error('复制请求已失效');return v}
  const types:Record<string,Blob|Promise<Blob>>={}
  if(count===1&&!hasText){
    // No base64 expansion or second large HTML representation for screenshots.
    types['image/png']=png(only).then(check)
  }else{
    types['text/plain']=new Blob([plain.join('').replace(/\n$/,'')],{type:'text/plain'})
  // Mixed selections need a single portable representation of the whole selection.
  types['text/html']=(async()=>{
    const encoded=new Map(await Promise.all([...images].map(async([id,b])=>[id,await dataUrl(b)] as const)))
    return check(new Blob([pieces.map(x=>typeof x==='string'?x:'<img alt="'+x.alt+'" src="'+encoded.get(x.id)+'">').join('')],{type:'text/html'}))
  })()
  }
  // Denial can happen before the OS consumes a promised representation.
  for(const value of Object.values(types))if(value instanceof Promise)void value.catch(()=>{})
  await navigator.clipboard.write([new ClipboardItem(types)])
}

export const imageCopyFailed='未能将图片写入系统剪贴板。请保持页面在前台后重试，或使用浏览器的“复制图片”。'
export function imageCopyHost(active:(doc:string)=>boolean,report:()=>void){
  const images=new Map<number,{doc:string;blob:Blob}>()
  let seq=0
  return {
    remember(id:number,doc:string,blob:Blob){images.set(id,{doc,blob})},
    command(data:{type?:string;id?:number;parts?:unknown},doc:string){
      if(data?.type==='releaseCopyImage'){if(data.id!==undefined)images.delete(data.id);return true}
      if(data?.type==='cancelImageCopy'){++seq;return true}
      if(data?.type!=='copyRenderedImages')return false
      const ticket=++seq,valid=()=>ticket===seq&&active(doc)
      if(!valid())return true
      if(!navigator.userActivation?.isActive){report();return true}
      void writeRenderedImages(data.parts,id=>{const res=images.get(id);return res?.doc===doc?res.blob:undefined},valid)
        .catch(()=>{if(valid())report()})
      return true
    }
  }
}