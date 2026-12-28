// Clipboard MIME flavours describe the same selection. Only byte-backed pictures
// can become local files. Unresolved references are kept as explicit slots.
export interface MissingPicture {alt:string;link?:string}
export type PictureFragment={files:File[];render:(paths:readonly string[])=>string;pure:boolean;notice?:string}
export interface PicturePlan {count:number;hasText:boolean;missing:MissingPicture[];complete:(extra:readonly File[]|'links'|'available')=>PictureFragment}
const limit=64*1024*1024,formats=/^image\/(?:png|jpeg|webp|gif)$/i
export const usableClipboardPicture=(f:File)=>!!f.size&&f.size<=limit&&formats.test(f.type)
const fail=()=>new Error('图片数据不完整或格式不支持，未修改文档。请使用 PNG、JPEG、GIF 或 WebP 图片重试。')
const skip=new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','IFRAME','OBJECT','SVG','MATH','HEAD','META','LINK','SELECT','TEXTAREA','BUTTON'])
const paragraph=new Set(['P','DIV','SECTION','ARTICLE','LI','BLOCKQUOTE','PRE','H1','H2','H3','H4','H5','H6','TR','FIGURE','FIGCAPTION'])
const allowed=new Set('p div section article h1 h2 h3 h4 h5 h6 blockquote em i strong b s del u sub sup a ul ol li pre code table tbody thead tfoot th td tr br hr figure figcaption'.split(' '))
function escapeText(value:string){
  return value.replace(/[\\*\x60_\[\]<>|~!#]/g,'\\$&').replace(/(^|\n)([ \t]*)([-+=]|(\d+)([.)]))(?=\s)/g,(_,line,pad,mark,n,end)=>line+pad+(n?n+'\\'+end:'\\'+mark))
}
function safeUrl(raw:string,picture=false){
  try{
    const u=new URL(raw)
    if(!/^https?:$/.test(u.protocol)&&(picture||u.protocol!=='mailto:')||u.username||u.password||u.href.length>8192)return
    return u.href.replace(/[()\\<>|]/g,c=>'%'+c.charCodeAt(0).toString(16))
  }catch{return}
}
export const clipboardPictureLink=(raw:string)=>safeUrl(raw,true)
// Untrusted HTML is parsed only in a detached template. The rich converter is
// given a newly constructed whitelist tree; it never receives an image URL,
// style, event, source-set, or unknown attribute that could trigger a load.
export function pictureFragment(html:string,items:readonly File[],toMarkdown:(s:string)=>string,ordered=false,supplement=false,textOnly=false,allowSingle=true):PicturePlan|undefined{
  if(!textOnly&&!/<img[\s/>]/i.test(html))return
  if(html.length>limit*1.4)throw new Error('图文片段过大，未修改文档。请分段粘贴。')
  const template=document.createElement('template');template.innerHTML=html
  const safe=document.createElement('div'),photos:HTMLImageElement[]=[],parts:(string|number)[]=[]
  const token='LMDIMG'+Array.from(crypto.getRandomValues(new Uint32Array(3)),x=>x.toString(36)).join('')+'Q'
  const slot=(n:number)=>token+n+'Z';let hasStructure=false,pending=0,seen=0,size=0
  const append=(part:string|number)=>{if(pending&&parts.length)parts.push('\n'.repeat(pending));pending=0;parts.push(part)}
  const visit=(node:Node,parent:HTMLElement,depth:number,verbatim=false)=>{
    if(++seen>20000||depth>128)throw new Error('图文片段结构过大，未修改文档。请分段粘贴。')
    if(node.nodeType===Node.TEXT_NODE){
      const value=node.nodeValue||'',text=verbatim?value:value.replace(/[\t\r\n ]+/g,' ')
      parent.append(document.createTextNode(value))
      if(text&&!(text===' '&&(pending||/[\r\n]/.test(value))))append(escapeText(text))
    }else if(node instanceof Element){
      if(skip.has(node.tagName)||node.namespaceURI!=='http://www.w3.org/1999/xhtml'||node.hasAttribute('hidden'))return
      if(node.tagName==='IMG'){
        if(photos.length>=64)throw new Error('单次图文粘贴最多支持 64 张图片。')
        parent.append(document.createTextNode(slot(photos.length)));append(photos.length);photos.push(node as HTMLImageElement);return
      }
      if(node.tagName==='INPUT'){
        if(node.getAttribute('type')?.toLowerCase()==='checkbox'){
          const cb=document.createElement('input');cb.type='checkbox';if(node.hasAttribute('checked'))cb.setAttribute('checked','')
          parent.append(cb);hasStructure=true
        }
        return
      }
      if(node.tagName==='BR'){parent.append(document.createElement('br'));pending=Math.min(2,pending+1);return}
      const block=paragraph.has(node.tagName),tag=node.localName
      let dest=parent
      if(allowed.has(tag)){
        const el=document.createElement(tag);parent.append(el);dest=el
        if(!['p','div','section','article','figure','figcaption'].includes(tag))hasStructure=true
        if(tag==='a'){const url=safeUrl(node.getAttribute('href')||'');if(url)el.setAttribute('href',url)}
        if(tag==='ol'&&/^\d{1,8}$/.test(node.getAttribute('start')||''))el.setAttribute('start',node.getAttribute('start')!)
        if(tag==='code'){const lang=Array.from(node.classList).find(c=>/^language-[\w+#.-]{1,40}$/i.test(c));if(lang)el.className=lang}
      }
      if(block)pending=2
      for(const child of node.childNodes)visit(child,dest,depth+1,verbatim||tag==='pre')
      if(block)pending=2
    }
  }
  for(const n of template.content.childNodes)visit(n,safe,0)
  if(!photos.length&&!textOnly)return
  const binary=items.filter(usableClipboardPicture)
  const files:File[]=[],index:number[]=[],alts:string[]=[],cache=new Map<string,number>()
  const missing:MissingPicture[]=[]
  const take=(file:File)=>{if(!usableClipboardPicture(file)||(size+=file.size)>limit)throw fail();files.push(file);return files.length-1}
  const sources=photos.map(img=>(img.getAttribute('src')||'').trim())
  // Decode only bounded, supported raster data; SVG, AVIF and malformed data
  // do not discard the rest of the selection or acquire permission for a URL.
  for(const src of new Set(sources)){
    if(!/^data:/i.test(src))continue
    const comma=src.indexOf(','),match=/^data:(image\/(?:png|jpeg|gif|webp));base64$/i.exec(src.slice(0,comma))
    if(!match||comma<0)continue
    const encoded=src.slice(comma+1);if(encoded.length/4*3+size>limit+2)throw fail()
    let raw:string;try{raw=atob(encoded)}catch{continue}
    const mime=match[1].toLowerCase()
    if(!(mime==='image/png'?raw.startsWith('\x89PNG\r\n\x1a\n'):mime==='image/jpeg'?raw.startsWith('\xff\xd8\xff'):
      mime==='image/gif'?/^GIF8[79]a/.test(raw):raw.startsWith('RIFF')&&raw.slice(8,12)==='WEBP'))continue
    const bytes=new Uint8Array(raw.length);for(let j=0;j<raw.length;j++)bytes[j]=raw.charCodeAt(j)
    cache.set(src,take(new File([bytes],'image.'+mime.split('/')[1],{type:mime})))
  }
  // Native files and RTF are alternate representations. Equal counts alone
  // do not establish HTML order. Only our own generated slots are ordered.
  const aligned=allowSingle&&binary.length===1&&photos.length===1||ordered&&binary.length===photos.length
  for(const [i,img] of photos.entries()){
    const src=sources[i],alt=(img.getAttribute('alt')||'image').replace(/[\u0000-\u001f]/g,' ').slice(0,512)
    alts.push(alt)
    if(src&&cache.has(src)){index.push(cache.get(src)!);continue}
    if(aligned&&binary.length){
      const file=binary[i],k=files.indexOf(file);index.push(k<0?take(file):k)
    }else{
      const k=~missing.length;missing.push({alt,link:/^https?:/i.test(src)?clipboardPictureLink(src):undefined});index.push(k);if(src&&!binary.length)cache.set(src,k)
    }
  }
  // The simple path preserves inline boundary whitespace and literal text
  // exactly. For lists, tables, marks and fences use the editor's own converter.
  const rich=hasStructure&&!supplement?toMarkdown(safe.innerHTML).replace(/^\n+|\n+$/g,''):null
  if(rich!==null&&photos.some((_,i)=>rich.split(slot(i)).length!==2))throw new Error('无法完整保留图文顺序，未修改文档。请分段粘贴。')
  const hasText=parts.some(p=>typeof p==='string'&&p.trim())
  return {count:photos.length,hasText,missing,complete(extra){
    if(extra==='available'){/* Missing slots may become ordinary links; never load their URLs. */}
    else if(extra==='links'){if(missing.some(m=>!m.link))throw fail()}
    else if(extra.length!==missing.length||extra.some(f=>!usableClipboardPicture(f))||size+extra.reduce((n,f)=>n+f.size,0)>limit)throw fail()
    const linkOnly=extra==='links',available=extra==='available',all=typeof extra==='string'?files:[...files,...extra]
    const hasLink=missing.some(m=>m.link)
    return {files:all,pure:!linkOnly&&!hasStructure&&!hasText&&!(available&&hasLink),render:paths=>{
      // Empty formatting/list markers must never replace an existing selection.
      if(!hasText&&!paths.some(Boolean)&&!(hasLink&&(available||linkOnly)))return ''
      const md=(i:number)=>{const n=index[i],label=escapeText(alts[i])
        if(n<0&&(linkOnly||available)){const link=missing[~n].link;return link?'['+label+']('+link+')':''}
        const path=paths[n>=0?n:files.length+(~n)]
        return path?'!['+label+']('+path+')':''
      }
      const pattern=new RegExp(token+'(\\d+)Z','g')
      const simple=()=>parts.map(p=>typeof p==='string'?p:md(p)).join('')
      if(rich===null)return simple()
      if(!photos.some((_,i)=>!md(i)))return rich.replace(pattern,(_,i)=>md(Number(i)))
      // Remove failed slots in the inert whitelist tree *before* converting
      // marks. Replacing Markdown markers afterwards could turn an empty bold
      // image into "****" (a horizontal rule), or leave an empty link.
      const copy=safe.cloneNode(true) as HTMLElement,walker=document.createTreeWalker(copy,NodeFilter.SHOW_TEXT)
      const emptied=new Set<Element>()
      for(let node=walker.nextNode();node;node=walker.nextNode()){
        const before=node.nodeValue||'',after=before.replace(pattern,(match,i)=>md(Number(i))?match:'')
        if(before!==after){node.nodeValue=after;for(let p=node.parentElement;p&&p!==copy;p=p.parentElement)emptied.add(p)}
      }
      for(const el of Array.from(emptied).reverse()){
        if(!el.textContent?.trim()&&!el.querySelector('input,br,hr')&&!el.matches('td,th,tr,thead,tbody,tfoot,table'))el.remove()
      }
      const reduced=toMarkdown(copy.innerHTML).replace(/^\n+|\n+$/g,'')
      if(photos.some((_,i)=>md(i)&&reduced.split(slot(i)).length!==2))return simple()
      return reduced.replace(pattern,(_,i)=>md(Number(i)))
    }}
  }}
}

export type PictureOrder='text-first'|'pictures-first'|'pictures-only'
// Explicit ordering of independently supplied representations: never infer
// where text or unmatched pictures belong in the original HTML selection.
export function addSeparatePictureText(fragment:PictureFragment,text:string,order:PictureOrder){
  if(order==='pictures-only'||!text)return fragment
  const literal=escapeText(text.replace(/\r\n?/g,'\n'))
  return {...fragment,pure:false,render:(paths:readonly string[])=>{
    const pictures=fragment.render(paths)
    return (order==='text-first'?[literal,pictures]:[pictures,literal]).filter(s=>s.trim()).join('\n\n')
  }}
}
export function addSeparatePictures(fragment:PictureFragment,extra:readonly File[],where:'before'|'after'){
  if(!extra.length)return fragment
  const first=where==='before'
  const files=first?[...extra,...fragment.files]:[...fragment.files,...extra]
  if(files.length>64||files.reduce((sum,f)=>sum+f.size,0)>limit)throw fail()
  return {files,pure:false,render:(paths:readonly string[])=>{
    const separate=(refs:readonly string[])=>extra.flatMap((file,i)=>refs[i]?['!['+escapeText(file.name.replace(/\.[^.]+$/,'')||'image')+']('+refs[i]+')']:[]).join('\n\n')
    return (first?[separate(paths.slice(0,extra.length)),fragment.render(paths.slice(extra.length))]:
      [fragment.render(paths.slice(0,fragment.files.length)),separate(paths.slice(fragment.files.length))]).filter(s=>s.trim()).join('\n\n')
  }}
}
