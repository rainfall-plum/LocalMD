// Clipboard MIME flavors are alternatives, not a list of things to append.
// HTML describes the order; byte-backed IMG nodes are imported as local assets.
// Parse only in a detached template (even a DOMParser document may load images).
export type PictureFragment={files:File[]; render:(paths:readonly string[])=>string; pure:boolean}
const limit=64*1024*1024, formats=/^image\/(?:png|jpe?g|webp|gif)$/i
const fail=()=>new Error('未粘贴：剪贴板没有提供可用的图片数据。请复制包含图片的内容，或用 Ctrl+Shift+V 只粘贴文字。')
const skip=new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','IFRAME','OBJECT','SVG','MATH','HEAD','META','LINK'])
const paragraph=new Set(['P','DIV','SECTION','ARTICLE','LI','BLOCKQUOTE','PRE','H1','H2','H3','H4','H5','H6','TR','FIGURE','FIGCAPTION'])
function escapeText(value:string){
  // Treat HTML text nodes as text, not author-supplied Markdown/HTML.
  return value.replace(/[\\*\x60_\[\]<>|~!#]/g,'\\$&').replace(/(^|\n)([ \t]*)([-+=]|(\d+)([.)]))(?=\s)/g,(_,line,pad,mark,n,end)=>line+pad+(n?n+'\\'+end:'\\'+mark))
}
export function pictureFragment(html:string,items:readonly File[]):PictureFragment|undefined{
  if(!/<img[\s/>]/i.test(html))return
  if(html.length>limit*1.4)throw new Error('图文片段过大，未修改文档。请分段粘贴。')
  const template=document.createElement('template');template.innerHTML=html
  const photos:HTMLImageElement[]=[],parts:(string|number)[]=[]
  let pending=0,seen=0,size=0
  const append=(part:string|number)=>{
    if(pending&&parts.length)parts.push('\n'.repeat(pending))
    pending=0;parts.push(part)
  }
  const visit=(node:Node,depth:number,verbatim=false)=>{
    if(++seen>20000||depth>128)throw new Error('图文片段结构过大，未修改文档。请分段粘贴。')
    if(node.nodeType===Node.TEXT_NODE){
      const value=node.nodeValue||'',text=verbatim?value:value.replace(/[\t\r\n ]+/g,' ')
      if(text&&!(text===' '&&(pending||/[\r\n]/.test(value))))append(escapeText(text))
    }else if(node instanceof Element){
      if(skip.has(node.tagName)||node.namespaceURI!=='http://www.w3.org/1999/xhtml'||node.hasAttribute('hidden'))return
      if(node.tagName==='IMG'){
        if(photos.length>=64)throw new Error('单次图文粘贴最多支持 64 张图片。')
        append(photos.length);photos.push(node as HTMLImageElement);return
      }
      if(node.tagName==='BR'){pending=Math.min(2,pending+1);return}
      const block=paragraph.has(node.tagName)
      if(block)pending=2
      for(const child of node.childNodes)visit(child,depth+1,verbatim||node.tagName==='PRE')
      if(block)pending=2
    }
  }
  for(const n of template.content.childNodes)visit(n,0)
  if(!photos.length)return
  const binary=items.filter(f=>formats.test(f.type))
  const unresolved=photos.filter(el=>!/^data:/i.test(el.getAttribute('src')||'')).length
  if(unresolved&&binary.length!==photos.length&&binary.length!==unresolved)throw fail()
  const files:File[]=[],index:number[]=[],alts:string[]=[],cache=new Map<string,number>();let next=0
  for(const [i,img] of photos.entries()){
    const src=img.getAttribute('src')||''
    let key:number,file:File
    alts.push((img.getAttribute('alt')||'image').replace(/[\r\n\u0000-\u001f]/g,' ').slice(0,512))
    if(/^data:/i.test(src)){
      if(cache.has(src)){index.push(cache.get(src)!);continue}
      const comma=src.indexOf(','),match=/^data:(image\/(?:png|jpeg|gif|webp));base64$/i.exec(src.slice(0,comma))
      if(!match||comma<0)throw fail()
      const encoded=src.slice(comma+1)
      if(!encoded||encoded.length/4*3+size>limit+2)throw fail()
      let raw:string
      try{raw=atob(encoded)}catch{throw fail()}
      const bytes=new Uint8Array(raw.length)
      for(let j=0;j<raw.length;j++)bytes[j]=raw.charCodeAt(j)
      file=new File([bytes],'image.'+match[1].split('/')[1],{type:match[1].toLowerCase()})
      key=files.length;cache.set(src,key)
    }else{
      // External/file/blob URLs are not fetched. A clipboard image file may
      // supply a missing IMG, but only when positional matching is unambiguous.
      file=binary[binary.length===photos.length?i:next++];key=files.indexOf(file)
      if(key>=0){index.push(key);continue}
      key=files.length
    }
    size+=file.size;if(!file.size||size>limit)throw fail()
    files.push(file);index.push(key)
  }
  return {files,pure:!parts.some(p=>typeof p==='string'&&p.trim()),render:paths=>parts.map(p=>typeof p==='string'?p:
    '!['+escapeText(alts[p])+']('+paths[index[p]]+')').join('')}
}
