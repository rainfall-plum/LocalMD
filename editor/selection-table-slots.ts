// A source witness for *top-level*, outer-piped rectangular GFM tables.
// Keep escaped pipes, nested blocks and ragged rows unsupported. The
// narrow inline-mark witness separately admits exact, pipe-free code spans.
import type {AstJsonObject} from './ast-view'
const children=(n:AstJsonObject)=>Array.isArray(n.Children)?n.Children as AstJsonObject[]:[]
export interface CellSlot{row:number;column:number;from:number;to:number;node:AstJsonObject;alignment:string}
// Pair exact runs within this already addressed cell; a token that crosses
// a physical pipe cannot be admitted. Confirm each raw spelling against an
// actual, ordered code node, not merely balanced Markdown-looking glyphs.
function exactCodeSpans(text:string,node:AstJsonObject){
 const spelled:string[]=[]
 for(let at=0;at<text.length;){
  const from=text.indexOf('`',at);if(from<0)break
  let open=from+1
  while(text[open]==='`')open++
  let close=open
  for(;;){
   close=text.indexOf('`',close);if(close<0)return false
   let end=close+1
   while(text[end]==='`')end++
   if(end-close===open-from){
    if(close===open)return false
    spelled.push(text.slice(from,end));at=end;break
   }
   close=end
  }
 }
 const actual:string[]=[]
 function walk(n:AstJsonObject):boolean{
  if(n.Type!=='NodeCodeSpan')return children(n).every(walk)
  const c=children(n)
  if(c.length!==3||c[1].Type!=='NodeCodeSpanContent'||typeof c[0].Data!=='string'||
     typeof c[1].Data!=='string'||!c[1].Data||c[0].Data!==c[2].Data)return false
  actual.push(c[0].Data+c[1].Data+c[2].Data);return true
 }
 return spelled.length>0&&walk(node)&&spelled.length===actual.length&&spelled.every((s,i)=>s===actual[i])
}
export function tableSlots(n:AstJsonObject,raw:string,narrowCodeSpans=false):CellSlot[]|undefined{
 if(n.Type!=='NodeTable'||typeof n.Data!=='string'||n.Data!==raw.replace(/\r\n/g,'\n')||
    /[\\\t]|\r(?!\n)/.test(raw)||!narrowCodeSpans&&raw.includes('`'))return
 const nodes=children(n),head=nodes[0]
 if(!head||head.Type!=='NodeTableHead'||children(head).length!==1)return
 const rows=[children(head)[0],...nodes.slice(1)]
 if(rows.some(r=>r.Type!=='NodeTableRow'))return
 const aligns=n.TableAligns
 if(!Array.isArray(aligns)||!aligns.length||rows.some(r=>children(r).length!==aligns.length))return
 const slots:CellSlot[]=[],alignment:string[]=[],sourceRows=raw.split(/\r?\n/)
 if(sourceRows.length!==rows.length+1)return
 let start=0
 for(let line=0;line<sourceRows.length;line++){
  const s=sourceRows[line];if(s[0]!=='|'||!s.trimEnd().endsWith('|'))return
  const last=s.trimEnd().length-1
  let col=0,bar=0
  for(let next=1;next<=last;next++){
   if(s[next]!=='|')continue
   if(col>=aligns.length)return
   let a=bar+1,b=next
   while(a<b&&s[a]===' ')a++
   while(b>a&&s[b-1]===' ')b--
   const text=s.slice(a,b)
   if(line===1){
    if(!/^:?-+:?$/.test(text))return
    const left=text.startsWith(':'),right=text.endsWith(':')
    const align=left&&right?2:left?1:right?3:0
    if(align!==aligns[col])return
    alignment.push(text)
   }else{
    const row=line===0?0:line-1,node=children(rows[row])[col]
    if(node.Type!=='NodeTableCell'||Number(node.TableCellAlign??0)!==aligns[col])return
    if(text.includes('`')&&!exactCodeSpans(text,node))return
    slots.push({row,column:col,from:start+a,to:start+b,node,alignment:''})
   }
   col++;bar=next
  }
  if(col!==aligns.length||bar!==last)return
  start+=s.length
  if(line+1<sourceRows.length)start+=raw[start]==='\r'?2:1
 }
 if(start!==raw.length)return
 for(const slot of slots)slot.alignment=alignment[slot.column]
 return slots
}
