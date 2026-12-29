// Only loaded on an explicit Markdown export containing LocalMD metadata.
// Keep the pinned parser in a disposable worker, not the host global scope.
import luteUrl from 'vditor/dist/js/lute/lute.min.js?url'
import { exportPortableMarkdown,type PortableMarkdownOptions } from '../shared/portableMarkdown'
type Parser={SetHeadingID:(enabled:boolean)=>void;RenderJSON:(source:string)=>string}
const selfParser=globalThis as unknown as {Lute?:{New:()=>Parser}}
self.onmessage=async(e:MessageEvent<{source:string;options:Omit<PortableMarkdownOptions,'render'>}>)=>{
  const {source,options}=e.data
  try{
    await import(/* @vite-ignore */ luteUrl)
    const parser=selfParser.Lute?.New()
    if(!parser)throw Error('Markdown parser unavailable')
    parser.SetHeadingID(true)
    self.postMessage(exportPortableMarkdown(source,{...options,render:md=>parser.RenderJSON(md)}))
  }catch{
    self.postMessage(exportPortableMarkdown(source,options))
  }
}
