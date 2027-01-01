// Explicit Markdown export. Recovery/history raw copy and the native
// rendered-image copy pipeline do not go through this module.
import { exportPortableMarkdown,indexHeader,needsPortableProof,portableWarningText,type PortableMarkdownResult } from '../shared/portableMarkdown'
import { type BufferDoc,workspace as ws } from './workspace'
import { beginCopyIntent,cancelOnNewCopyIntent,copyValue,isCopyIntentCurrent } from './filePaths'

async function verifiedIndex(source:string,doc:BufferDoc):Promise<boolean>{
  if(!doc.file.generatedIndex||doc.file.generatedIndexIssue||doc.currentDisk.truncated)return false
  const m=indexHeader.exec(source)
  if(!m)return false
  try{
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source.slice(m[0].length)))
    return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')===m[2]
  }catch{return false}
}

async function portable(source:string,doc:BufferDoc,intent:number):Promise<PortableMarkdownResult|undefined>{
  const options={truncated:!!doc.currentDisk.truncated}
  const fallback=()=>exportPortableMarkdown(source,options)
  if(!needsPortableProof(source)||source.length>128*1024||options.truncated)return fallback()
  const verifiedGeneratedIndex=indexHeader.test(source)&&await verifiedIndex(source,doc)
  if(!isCopyIntentCurrent(intent))return
  if(typeof Worker==='undefined')return fallback()
  return new Promise(resolve=>{
    let worker:Worker
    try {worker=new Worker(new URL('./portableMarkdown.worker.ts',import.meta.url),{type:'module'})}
    catch {resolve(fallback());return}
    let finished=false
    const finish=(result:PortableMarkdownResult|undefined)=>{
      if(finished)return
      finished=true;clearTimeout(timer);unsubscribe();worker.terminate();resolve(result)
    }
    const failed=()=>{if(!finished)finish(isCopyIntentCurrent(intent)?fallback():undefined)}
    const timer=setTimeout(failed,8000)
    const unsubscribe=cancelOnNewCopyIntent(()=>finish(undefined))
    worker.onmessage=e=>finish(e.data as PortableMarkdownResult)
    worker.onerror=failed;worker.onmessageerror=failed
    try{worker.postMessage({source,options:{...options,verifiedGeneratedIndex}})}
    catch{failed()}
  })
}

export async function copyDocumentMarkdown(doc:BufferDoc,{raw=false,intent=beginCopyIntent()}:{raw?:boolean;intent?:number}={}){
  if(!isCopyIntentCurrent(intent))return false
  if(doc.composing){ws.notify('请先完成正在输入的文字，再复制文档。',true);return false}
  // Freeze the authoritative host snapshot at the user's copy action.
  // Conversion cannot update doc.text, dirty state, save or history.
  const source=doc.text
  const result=raw?{text:source,warnings:[],converted:0}:await portable(source,doc,intent)
  if(!result||!isCopyIntentCurrent(intent))return false
  if(!document.hasFocus()){ws.notify('页面已失去焦点，未覆盖剪贴板。请返回本页重新复制。',true);return false}
  const warning=portableWarningText(result.warnings)
  const label=doc.currentDisk.truncated?'已复制当前预览（非全文）':raw?'已复制原文':'已复制 Markdown 内容'
  return copyValue(result.text,{intent,success:label+(warning?'：'+warning:'')})
}
