import {clipboardHtmlText,clipboardPictures,unmatchedClipboardPictures,type ClipboardPayload} from './clipboard-input'
import {pictureFragment,clipboardPictureLink,addSeparatePictureText,addSeparatePictures,type PictureFragment} from './clipboard-pictures'

const skip='部分图片未能粘贴。',link='缺少图片数据，已保留为普通链接。'
const appended='无法定位的图片已放在粘贴内容末尾。'
export const nothingToPaste='没有可粘贴的文字或图片，文档未更改。'
type PastePlan={fragment?:PictureFragment;plain?:string;notice?:string}

// The data store was captured inside the trusted paste event. Plan using its
// inert representations only, never fetching a clipboard URL or filesystem path.
export async function planPartialPaste(data:ClipboardPayload,content:string,convert:(html:string)=>string,knownText?:string):Promise<PastePlan>{
  let images:File[]=[],rejected=false,conflict=false
  try{({images,rejected,conflict}=await clipboardPictures(data))}catch{rejected=true}
  const htmlText=knownText??clipboardHtmlText(data.html)
  const oversized=content.length>8*1024*1024
  const visible=oversized?'':content.trim()
  const nameOnly=!!visible&&visible.length<=512&&!htmlText&&['image',...data.files.flatMap(f=>[f.name,f.name.replace(/\.[^.]+$/,'')])]
    .some(s=>s.toLowerCase()===visible.toLowerCase())
  let plain=nameOnly||!visible||/^[\u200b\ufffc\s]*$/.test(visible)?'':content
  let plan:ReturnType<typeof pictureFragment>
  try{if(data.html)plan=pictureFragment(data.html,images,convert,false,false,!!htmlText,!rejected&&!conflict)}catch{rejected=true}
  // Some desktop apps repeat the image address as text/plain. A temporary
  // URL is neither an image nor a caption. Never leak it into the note, or
  // write an HTTP link twice when a missing image already yields that link.
  if(plain&&!plan?.hasText&&!htmlText){
    if(/^(?:file:|blob:|cid:|data:)/i.test(visible)&&visible.split(/\r?\n/).every(line=>/^(?:file:\/[^\r\n]*|blob:[^\s]+|cid:[^\s]+|data:image\/[^\s]+)$/i.test(line.trim())))plain=''
    else if(plan?.count===1&&plan.missing[0]?.link&&clipboardPictureLink(plain.trim())===plan.missing[0].link)plain=''
  }
  let fragment=plan?.complete('available')
  const extra=await unmatchedClipboardPictures(images,fragment?.files??[])
  let unordered=false
  if(fragment){
    if(!plan?.hasText&&!htmlText&&plain){fragment=addSeparatePictureText(fragment,plain,'text-first');unordered=images.length>0||fragment.files.length>0}
    if(extra.length){
      // A separate image block can follow the whole recognised selection; it
      // never substitutes for an ambiguous image slot within it.
      try{fragment=addSeparatePictures(fragment,extra,'after');unordered=true}catch{rejected=true}
    }
  }else if(images.length){
    // No layout: keep the captured file order, not an invented HTML order.
    const base:PictureFragment={files:[],pure:false,render:()=>''}
    const pictures=addSeparatePictures(base,images,'after')
    fragment={...pictures,pure:true}
    if(plain){fragment=addSeparatePictureText(fragment,plain,'text-first');unordered=true}
    else unordered=conflict||images.length>1&&!!data.rtf
  }
  if(!fragment)return plain?{plain,notice:skip}:{notice:oversized?'文字过长，请分段粘贴。文档未更改。':nothingToPaste}
  const missing=plan?.missing??[],hasLinks=missing.some(m=>m.link),unusable=missing.some(m=>!m.link)
  fragment.notice=[...(oversized&&!plan?.hasText?['独立文字过长，请分段粘贴。']:[]),...(rejected||unusable?[skip]:[]),...(hasLinks?[link]:[]),...(unordered?[appended]:[])].join('')||undefined
  if(!fragment.files.length&&!fragment.render([]).trim())return {notice:nothingToPaste}
  return {fragment}
}

// One passive, short-lived status per iframe. No dialog, focus change, or
// pointer target, and an older timer cannot dismiss a newer warning.
let notice:HTMLElement|undefined,timer:number|undefined
export function clearPasteNotice(){window.clearTimeout(timer);notice?.remove();notice=undefined}
export function pasteNotice(text:string){
  clearPasteNotice()
  const node=document.createElement('div')
  node.className='lmd-paste-notice';node.setAttribute('role','status');node.setAttribute('aria-atomic','true')
  document.body.append(node);node.textContent=text;notice=node
  timer=window.setTimeout(clearPasteNotice,3600)
}
