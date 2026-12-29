// Rich serializers align GFM tables. Restore source spelling only for the same table,
// never by its current ordinal alone. Formatting inside a code example is data.
type Hit={raw:string; at:number; indent:number; listDepth?:number}
type Rec={original:string;aligned:string;left:string;right:string;gap?:number}
export type TableStyles=ReturnType<typeof rememberTables>
const table=/^( *)\|[^\n]*\|[ \t]*\n\1\|[ \t:\-|]+\|[ \t]*(?:\n\1\|[^\n]*\|[ \t]*)*/gm
function hits(text:string):Hit[]{
  const rows:Hit[]=Array.from(text.matchAll(table),m=>({raw:m[0],at:m.index!,indent:m[1].length}))
  const deep=new Map(rows.filter(r=>r.indent>3).map(r=>[r.at,r]))
  if(!rows.length||!deep.size&&!/(?:`{3}|~{3})/.test(text))return rows
  // Four spaces alone are an indented code block, not a GFM table.
  // A deeply indented table must start at a witnessed list content column.
  // Track only explicit space-indented list markers outside fenced examples;
  // tabs, lazy/quoted ownership and extra indentation stay conservative.
  const listColumns:number[]=[]
  let uncertainRaw=false
  // Use fence length and kind; shorter backticks in a quadruple fence are literal.
  const spans:[number,number][]=[]
  let open:{from:number;kind:string;width:number;quote:number}|undefined
  const lines=/^((?: {0,3}>[ \t]?)*)([^\n]*)/gm
  for(const m of text.matchAll(lines)){
    const quote=m[1].split('>').length-1,pos=m.index!
    if(open&&quote<open.quote){spans.push([open.from,pos]);open=undefined}
    if(deep.size&&!open&&!uncertainRaw&&m[2].includes('<')){
      // Do not invent a container parser for raw HTML. Only a single,
      // closed comment occupying its whole line (e.g. a TOC marker) is
      // harmless. Two forward searches also bound repeated unclosed
      // markers: never retry a failed close search at each opening marker.
      const line=m[2],comment=line.indexOf('<!--')
      if(comment>=0){
        const close=line.indexOf('-->',comment+4)
        if(close<0||/\S/.test(line.slice(0,comment))||/\S/.test(line.slice(close+3)))uncertainRaw=true
      }else{
        const body=line.replace(/^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*/,'')
        if(/^<(?:[!?]|\/?[A-Za-z][A-Za-z0-9:-]*(?=[ \t/>]|$))/.test(body))uncertainRaw=true
      }
    }
    if(deep.size&&!open&&!uncertainRaw&&m[2].trim()){
      const column=/^ */.exec(m[2])![0].length
      if(quote||m[2][column]==='\t')listColumns.length=0
      else{
        while(listColumns.length&&column<listColumns.at(-1)!)listColumns.pop()
        const parent=listColumns.at(-1)??0
        const candidate=deep.get(pos)
        if(candidate&&listColumns.length&&column===parent)candidate.listDepth=listColumns.length
        // Never treat a marker in an indented code block as a real child LI.
        const marker=/^( *)(?:[-+*]|\d{1,9}[.)])( {1,4})(?=\S)/.exec(m[2])
        if(marker&&column-parent<=3)listColumns.push(marker[0].length)
      }
    }
    const f=/^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(m[2])
    if(!f)continue
    if(open){
      if(quote===open.quote&&f[1][0]===open.kind&&f[1].length>=open.width&&!f[2].trim()){spans.push([open.from,pos+m[0].length]);open=undefined}
    }else if(f[1][0]!=='`'||!f[2].includes('`'))open={from:pos,kind:f[1][0],width:f[1].length,quote}
  }
  if(open)spans.push([open.from,text.length])
  let i=0
  return rows.filter(m=>{while(i<spans.length&&spans[i][1]<=m.at)i++;return (i===spans.length||m.at<spans[i][0])&&(m.indent<=3||!uncertainRaw&&m.listDepth!==undefined)})
}
// Deep candidates additionally require a corresponding real rich LI table.
// Equal candidate and node counts alone must not claim an indented literal.
function matchesNodes(rows:Hit[],nodes:Element[]){
  if(rows.length!==nodes.length)return false
  return rows.every((row,i)=>{
    if(row.indent<=3)return true
    let depth=0
    for(let li=nodes[i].closest?.('li');li;li=li.parentElement?.closest?.('li')??null)depth++
    return depth===row.listDepth
  })
}
function reindentedSource(r:Rec,raw:string):string|undefined{
  const from=/^ */.exec(r.aligned)![0],to=/^ */.exec(raw)![0],original=/^ */.exec(r.original)![0]
  const delta=to.length-from.length
  if(!delta||original.length+delta<0||
     r.aligned.split('\n').map(line=>line.slice(from.length)).join('\n')!==raw.split('\n').map(line=>line.slice(to.length)).join('\n'))return
  const indent=' '.repeat(original.length+delta)
  return r.original.split('\n').map(line=>indent+line.slice(original.length)).join('\n')
}
function neighbors(text:string,h:Hit){
  let a=h.at,b=h.at+h.raw.length
  while(a>0&&text.charCodeAt(a-1)===10)a--
  while(b<text.length&&text.charCodeAt(b)===10)b++
  const rightEnd=text.indexOf('\n',b)
  return {left:text.slice(text.lastIndexOf('\n',a-1)+1,a),right:text.slice(b,rightEnd<0?text.length:rightEnd),gap:h.at-a}
}
const compact=(s:string)=>s.split('\n').map((line,i)=>line.split('|').map(c=>i===1?c.trim().replace(/-+/g,'-'):c.trim()).join('|')).join('\n')
export function rememberTables(src:string,serialized:string,nodes:Element[],ir:boolean){
  const records:Rec[]=[],byNode=new WeakMap<Element,Rec>(),byContent=new Map<string,Rec[]>(),byHeader=new Map<string,Rec[]>()
  const a=hits(src),b=hits(serialized)
  if(matchesNodes(a,nodes)&&matchesNodes(b,nodes))for(let i=0;i<a.length;i++){
    const l=a[i],r=b[i],same=compact(l.raw)===compact(r.raw),x=neighbors(src,l),y=neighbors(serialized,r)
    const gap=ir&&same&&l.raw.startsWith('|')&&x.left&&x.left===y.left&&x.gap>=2&&y.gap===x.gap+1?x.gap:undefined
    const rec={original:same?l.raw:r.raw,aligned:r.raw,left:y.left,right:y.right,gap}
    records.push(rec);byNode.set(nodes[i],rec)
    const key=r.raw.slice(0,r.raw.indexOf('\n')),bucket=byHeader.get(key)
    if(bucket)bucket.push(rec);else byHeader.set(key,[rec])
    const g=byContent.get(rec.aligned);if(g)g.push(rec);else byContent.set(rec.aligned,[rec])
  }
  // Only undo snapshots receive ephemeral provenance. Never infer the
  // identity of a newly inserted/reordered table from its current position.
  const history=new Map<string,Rec>(),historyId=new Map<Rec,string>()
  for(const rec of records)if(rec.gap!==undefined){
    const token=crypto.randomUUID();history.set(token,rec);historyId.set(rec,token)
  }
  return {records,byNode,byContent,byHeader,history,historyId}
}
// Moving a row changes its position, not its source spelling. Preserve the
// original separator, escapes and spacing only on a proven row permutation.
function permutedSource(r:Rec, now:string):string|undefined {
  if(r.original===r.aligned)return
  const from=r.aligned.split('\n'), out=now.split('\n'), src=r.original.split('\n')
  if(from.length!==out.length||from.length!==src.length||from.length<4||from[0]!==out[0]||from[1]!==out[1])return
  const records=new Map<string,{source:string;count:number}>()
  for(let i=2;i<from.length;i++){
    const k=from[i],old=records.get(k)
    if(old && old.source!==src[i])return // serialized duplicates with different source spellings
    if(old)old.count++;else records.set(k,{source:src[i],count:1})
  }
  const restored=[src[0],src[1]]
  for(const line of out.slice(2)){
    const item=records.get(line)
    if(!item?.count)return
    item.count--;restored.push(item.source)
  }
  return restored.join('\n')
}
export function restoreTableStyles(serialized:string,layout:TableStyles,nodes:Element[],exactTable?:(node:Element,original:string,aligned:string)=>void){
  const rows=hits(serialized),parts:string[]=[]
  if(!matchesNodes(rows,nodes))return {text:serialized,ambiguous:layout.records.some(r=>r.original!==r.aligned||r.gap!==undefined)}
  const known=nodes.map(n=>layout.byNode.get(n))
  const used=new Set(known.filter((r):r is Rec=>!!r))
  const unknown=new Map<string,number[]>()
  rows.forEach((r,i)=>{if(!known[i]){const g=unknown.get(r.raw);if(g)g.push(i);else unknown.set(r.raw,[i])}})
  let ambiguous=false
  for(const [raw,ids] of unknown){
    const refs=layout.byContent.get(raw)?.filter(r=>!used.has(r))??[]
    if(!refs.length){
      // Native undo/redo can replace the table element wholesale. Recover
      // its spelling only when both block neighbours and every row match.
      // A new/edited table or ambiguous duplicates keep their own serializer.
      if(ids.length===1){
        const id=ids[0], near=neighbors(serialized,rows[id])
        const bucket=layout.byHeader.get(raw.slice(0,raw.indexOf('\n')))
        if(bucket && bucket.length<=64){
          const matches=bucket.filter(r=>!used.has(r)&&r.left===near.left&&r.right===near.right&&permutedSource(r,raw)!==undefined)
          if(matches.length===1){known[id]=matches[0];used.add(matches[0]);layout.byNode.set(nodes[id],matches[0])}
        }
      }
      continue
    }
    if(refs.length===1&&ids.length===1){known[ids[0]]=refs[0];continue}
    // If Vditor rebuilt adjacent DOM nodes, identify distinct source spellings
    // by their surrounding blocks. Never assign the removed table's spelling.
    if(refs.length===ids.length&&refs.every(r=>r.original===refs[0].original)){
      ids.forEach((id,i)=>known[id]=refs[i]);continue
    }
    if(refs.length>64||ids.length>64){if(refs.some(r=>r.original!==raw||r.gap!==undefined))ambiguous=true;continue}
    const near=ids.map(id=>({id,...neighbors(serialized,rows[id])}))
    // Bidirectional uniqueness matters. A newly inserted duplicate may share one
    // neighbor with a survivor that matches both; never let the weak match steal it.
    for(const score of [2,1]){
      const votes=new Map<Rec,number[]>(),singles=new Map<number,Rec>()
      for(const n of near)if(!known[n.id]){
        const candidates=refs.filter(r=>!used.has(r)&&Number(!!r.left&&r.left===n.left)+Number(!!r.right&&r.right===n.right)===score)
        if(candidates.length===1)singles.set(n.id,candidates[0])
        for(const r of candidates){const v=votes.get(r);if(v)v.push(n.id);else votes.set(r,[n.id])}
      }
      for(const [id,r] of singles)if(votes.get(r)?.length===1){known[id]=r;used.add(r)}
    }
    if(ids.some(i=>!known[i])&&refs.some(r=>!used.has(r)&&(r.original!==raw||r.gap!==undefined)))ambiguous=true
  }
  let end=0
  rows.forEach((m,i)=>{
    let prefix=serialized.slice(end,m.at)
    const r=known[i], unchanged=r&&r.aligned===m.raw
    if(unchanged&&!ambiguous)exactTable?.(nodes[i],r.original,r.aligned)
    // Reindent only a surviving live table (or exact history identity),
    // never a coincidentally equal source block at a new depth.
    const relocated=r&&layout.byNode.get(nodes[i])===r?reindentedSource(r,m.raw):undefined
    // Only a proved, actually relocated table with noncanonical spelling
    // needs provenance on the existing detached undo clone. Vditor replaces
    // live nodes wholesale on redo; an ordinal or content guess is unsafe.
    if(relocated!==undefined&&r&&r.original!==r.aligned&&!layout.historyId.has(r)){
      const token=crypto.randomUUID();layout.history.set(token,r);layout.historyId.set(r,token)
    }
    if(r?.gap!==undefined){const n=neighbors(serialized,m);if(n.left===r.left&&(unchanged||n.right===r.right)&&n.gap===r.gap+1)prefix=prefix.slice(0,-1)}
    parts.push(prefix,unchanged?r.original:relocated ?? (r && permutedSource(r,m.raw)) ?? m.raw);end=m.at+m.raw.length
  })
  return {text:parts.join('')+serialized.slice(end),ambiguous}
}

// Vditor restores rich history by replacing all live nodes. Only an exact
// token we put on the detached undo clone can restore the gap witness for
// an edited table. Unknown/copy/reorder cases still use the conservative
// ordinary rules above. This metadata never appears in Markdown or a live
// editor outside the synchronous history restore.
const undoTable='data-lmd-history-table'
export function snapshotTableHistory(layout:TableStyles|undefined,live:HTMLElement,clone:HTMLElement){
  if(!layout?.history.size)return
  const from=live.querySelectorAll('table'),to=clone.querySelectorAll('table')
  if(from.length!==to.length)return
  for(let i=0;i<from.length;i++){
    const table=to[i],rec=layout.byNode.get(from[i]),token=rec&&layout.historyId.get(rec)
    if(token)table.setAttribute(undoTable,token)
    else table.removeAttribute(undoTable)
  }
}
export function restoreTableHistory(layout:TableStyles|undefined,pane:HTMLElement){
  if(!layout?.history.size)return
  for(const table of pane.querySelectorAll('table['+undoTable+']')){
    const rec=layout.history.get(table.getAttribute(undoTable)!)
    if(rec)layout.byNode.set(table,rec)
    table.removeAttribute(undoTable)
  }
}
