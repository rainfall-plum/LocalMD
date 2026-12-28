import {clipboardRtfImages} from './clipboard-rtf'
import {pictureFragment,usableClipboardPicture} from './clipboard-pictures'

// Read the drag data store synchronously. Chromium revokes access as soon as
// the paste handler returns. Retain only the formats used by the editor.
export function captureClipboard(data:DataTransfer){
  let types:string[]=[],knownTypes=false,fileReadError=false
  try{types=Array.from(data.types,t=>t.toLowerCase());knownTypes=true}catch{/* other flavours may still be readable */}
  const read=(name:string)=>{
    try{return !knownTypes||types.includes(name)?data.getData(name):''}catch{return ''}
  }
  let files:File[]=[]
  try{files=Array.from(data.files).slice(0,maxPictures+1)}catch{fileReadError=true/* try items instead */}
  // FileList and items overlap. Pair each file occurrence at most once, even
  // when the browser materializes different File wrappers for the same item.
  const unused=files.slice()
  let items:DataTransferItem[]=[]
  try{items=Array.from(data.items||[])}catch{fileReadError=true/* a broken item list must not hide other flavours */}
  for(const item of items){
    if(files.length>maxPictures)break // retain the overflow witness, never truncate to an accepted subset
    try{
      if(item.kind!=='file')continue
      const file=item.getAsFile()
      if(!file){fileReadError=true;continue}
      let i=unused.findIndex(f=>f===file)
      if(i<0)i=unused.findIndex(f=>f.name===file.name&&f.size===file.size&&f.type===file.type)
      if(i>=0)unused.splice(i,1)
      else files.push(file)
    }catch{fileReadError=true/* unreadable file item: preserve the other available data */}
  }
  const plain=read('text/plain'),markdown=read('text/markdown'),html=read('text/html')
  const textRtf=read('text/rtf'),appRtf=read('application/rtf')
  const rtf=textRtf.includes('\\pict')||!appRtf?textRtf:appRtf
  const rtfFallback=textRtf&&appRtf&&textRtf!==appRtf?(rtf===textRtf?appRtf:textRtf):''
  const uri=read('text/uri-list')
  const urls=(uri.length<=8*1024*1024?uri:'').split(/\r?\n/).filter(s=>{
    if(!/^https?:\/\//i.test(s)||s.length>8192)return false
    try{const u=new URL(s);return !u.username&&!u.password}catch{return false}
  }).join('\n')
  const marker='application/x-localmd-list-literal-gt',literal=read(marker)
  return {types,files,plain,markdown,html,rtf,rtfFallback,urls,fileReadError,getData:(name:string)=>name===marker?literal:''}
}
export type ClipboardPayload=ReturnType<typeof captureClipboard>

// No live DOM, resource fetch, CSS, script or path resolution. This is the
// explicit "text only" fallback for HTML without a plain text representation.
export function clipboardHtmlText(html:string){
  if(!html||html.length>8*1024*1024)return ''
  const template=document.createElement('template')
  template.innerHTML=html
  const fragment=template.content
  for(const node of fragment.querySelectorAll('script,style,noscript,template,iframe,object,svg,math,head,select,textarea,button,[hidden]'))node.remove()
  for(const node of fragment.querySelectorAll('br,p,div,section,article,li,blockquote,pre,h1,h2,h3,h4,h5,h6,tr,figure,figcaption'))node.after('\n')
  for(const cell of fragment.querySelectorAll('td,th'))cell.after('\t')
  return (fragment.textContent||'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
}

function rasterType(b:Uint8Array){
  const head=String.fromCharCode(...b)
  if(head.startsWith('\x89PNG\r\n\x1a\n'))return 'image/png'
  if(head.startsWith('\xff\xd8\xff'))return 'image/jpeg'
  if(/^GIF8[79]a/.test(head))return 'image/gif'
  if(head.startsWith('RIFF')&&head.slice(8,12)==='WEBP')return 'image/webp'
}
// Only inspect a small prefix. The existing server still decodes and checks
// the entire image and enforces pixel, format, lease and storage limits.
export async function rasterPicture(file:File){
  if(!file.size||file.size>64*1024*1024)return
  try{
    const type=rasterType(new Uint8Array(await file.slice(0,12).arrayBuffer()))
    if(type)return type===file.type?file:new File([file],file.name,{type,lastModified:file.lastModified})
  }catch{ /* An expired temporary file must not suppress a different format. */ }
}

const maxPictures=64,maxBytes=64*1024*1024
function boundPictures(files:readonly File[]){
  if(files.length>maxPictures||files.reduce((sum,f)=>sum+f.size,0)>maxBytes)
    throw new Error('图文复制内容过大，请分段粘贴。')
}

// Match alternative representations by occurrence, not by metadata. This
// also matches an HTML data URI to a file/RTF picture without guessing the
// order. Only compare byte-proven duplicates; even the digest is not proof.
export async function unmatchedClipboardPictures(candidates:readonly File[],used:readonly File[]):Promise<File[]>{
  boundPictures(candidates);boundPictures(used)
  const consumed=used.map(()=>false),matched=candidates.map(()=>false)
  // Identity is already proof of bytes (File is immutable).
  candidates.forEach((f,i)=>{
    const j=used.findIndex((u,n)=>!consumed[n]&&u===f)
    if(j>=0){consumed[j]=true;matched[i]=true}
  })
  const group=(f:File)=>f.size+':'+f.type
  const byGroup=new Map<string,number[]>()
  used.forEach((f,i)=>{if(!consumed[i]){
    const k=group(f),g=byGroup.get(k)??[];g.push(i);byGroup.set(k,g)
  }})
  const digests=new WeakMap<File,Promise<string|undefined>>()
  const hash=(f:File)=>{
    const cached=digests.get(f);if(cached)return cached
    const digest=(async()=>{
      try{
        const bytes=await f.arrayBuffer()
        try{
          if(globalThis.crypto?.subtle){
            const sha=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
            return Array.from(sha,x=>x.toString(16).padStart(2,'0')).join('')
          }
        }catch{/* a sandbox may not provide SubtleCrypto */}
        // A fast bucket key, followed by an exact byte comparison below.
        let a=2166136261,b=5381
        for(const x of new Uint8Array(bytes)){a=Math.imul(a^x,16777619);b=Math.imul(b^x,33)}
        return a.toString(16)+':'+b.toString(16)
      }catch{return undefined}
    })()
    digests.set(f,digest);return digest
  }
  for(const [i,file] of candidates.entries()){
    if(matched[i])continue
    const js=byGroup.get(group(file))?.filter(j=>!consumed[j])
    if(!js?.length)continue
    const key=await hash(file);if(key===undefined)continue
    // Hash each candidate at most once, read the full data only when the
    // bucket matches; no repeated pairwise copying for equal-size images.
    let bytes:Uint8Array|undefined
    for(const j of js){
      if(await hash(used[j])!==key)continue
      try{
        bytes??=new Uint8Array(await file.arrayBuffer())
        const other=new Uint8Array(await used[j].arrayBuffer())
        if(bytes.every((v,n)=>v===other[n])){
          consumed[j]=true;matched[i]=true;break
        }
      }catch{/* expired temporary file: leave its occurrence unresolved */}
    }
  }
  return candidates.filter((_,i)=>!matched[i])
}

export async function clipboardPictures({files,rtf,rtfFallback,fileReadError}:ClipboardPayload){
  boundPictures(files)
  const native=(await Promise.all(files.map(rasterPicture))).filter((f):f is File=>!!f)
  const images=native.slice()
  let nonempty=native.length>0,conflict=false,damaged=false
  for(const value of new Set([rtf,rtfFallback])){
    if(!value)continue
    const embedded=clipboardRtfImages(value,()=>{damaged=true})
    if(!embedded.length&&value.includes('\\pict'))damaged=true
    // Alternate MIME flavours can carry the same images at different wrapper
    // positions. Preserve repetitions in each flavour and surface ambiguity.
    const extra=await unmatchedClipboardPictures(embedded,images)
    if(nonempty&&extra.length)conflict=true
    images.push(...extra)
    boundPictures(images)
    nonempty=images.length>0
  }
  return {images,conflict,rejected:fileReadError||damaged||native.length!==files.length}
}
// A supplement is one picture, never the first entry of an ambiguous list.
export async function supplementalPicture(data:ClipboardPayload){
  const {images}=await clipboardPictures(data)
  const plan=pictureFragment(data.html,images,()=>'',false,true)
  if(plan){
    if(plan.missing.length||plan.count!==1)return
    const files=plan.complete([]).files
    if(files.length!==1||!usableClipboardPicture(files[0]))return
    if((await unmatchedClipboardPictures(images,files)).length)return
    return files[0]
  }
  return images.length===1?images[0]:undefined
}
