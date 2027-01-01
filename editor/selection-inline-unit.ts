// Verify that source-mode link and inline-code insertion owns one literal
// inline leaf, not two table cells on the same physical Markdown line.
import type {BlockModel} from './block-model'
import {prepareInlineRows} from './selection-conversion'

export function sourceInlineUnitAllowed(model:BlockModel,start:number,end:number,name:'link'|'inline-code'){
 const parts=prepareInlineRows(model,{start,end})
 if(parts?.length!==1)return false
 const p=parts[0],row=p.row
 if(start<row.from||end>row.to)return false
 const text=model.source.slice(start,end)
 if(!text||text!==text.trim()||/[\r\n\x60\\\[\]<>]/.test(text)||text!==row.visible.slice(p.a,p.b))return false
 // Matching visible text alone is not proof: raw positions may also
 // include syntax from separate AST leaves with the same visible spelling.
 function oneLeaf(nodes:typeof row.tree,from:number):boolean{
  for(const n of nodes){
   const to=from+n.raw.length
   if(from<=start&&end<=to){
    if(!n.mark)return true
    if(!/^(NodeStrong|NodeEmphasis|NodeStrikethrough):/.test(n.mark))return false
    return oneLeaf(n.children,from+n.open.length)
   }
   from=to
  }
  return false
 }
 return (name==='link'||name==='inline-code')&&oneLeaf(row.tree,row.from)
}
