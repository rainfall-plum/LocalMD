// Rich serializers align GFM tables. Restore source spelling only for the same table,
// never by its current ordinal alone. Formatting inside a code example is data.
type Hit={raw:string; at:number}
type Rec={original:string;aligned:string;left:string;right:string;gap?:number}
export type TableStyles=ReturnType<typeof rememberTables>
const table=/^( {0,3})\|[^\n]*\|[ \t]*\n\1\|[ \t:\-|]+\|[ \t]*(?:\n\1\|[^\n]*\|[ \t]*)*/gm
function hits(text:string):Hit[]{
  const rows=Array.from(text.matchAll(table),m=>({raw:m[0],at:m.index!}))
  if(!rows.length||!/(?:`{3}|~{3})/.test(text))return rows
  // Use fence length and kind; shorter backticks in a quadruple fence are literal.
  const spans:[number,number][]=[]
  let open:{from:number;kind:string;width:number;quote:number}|undefined
  const lines=/^((?: {0,3}>[ \t]?)*)([^\n]*)/gm
  for(const m of text.matchAll(lines)){
    const quote=m[1].split('>').length-1,pos=m.index!
    if(open&&quote<open.quote){spans.push([open.from,pos]);open=undefined}
    const f=/^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(m[2])
    if(!f)continue
    if(open){
      if(quote===open.quote&&f[1][0]===open.kind&&f[1].length>=open.width&&!f[2].trim()){spans.push([open.from,pos+m[0].length]);open=undefined}
    }else if(f[1][0]!=='`'||!f[2].includes('`'))open={from:pos,kind:f[1][0],width:f[1].length,quote}
  }
  if(open)spans.push([open.from,text.length])
  let i=0
  return rows.filter(m=>{while(i<spans.length&&spans[i][1]<=m.at)i++;return i===spans.length||m.at<spans[i][0]})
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
  const records:Rec[]=[],byNode=new WeakMap<Element,Rec>(),byContent=new Map<string,Rec[]>()
  const a=hits(src),b=hits(serialized)
  if(a.length===b.length&&b.length===nodes.length)for(let i=0;i<a.length;i++){
    const l=a[i],r=b[i],same=compact(l.raw)===compact(r.raw),x=neighbors(src,l),y=neighbors(serialized,r)
    const gap=ir&&same&&l.raw.startsWith('|')&&x.left&&x.left===y.left&&x.gap>=2&&y.gap===x.gap+1?x.gap:undefined
    const rec={original:same?l.raw:r.raw,aligned:r.raw,left:y.left,right:y.right,gap}
    records.push(rec);byNode.set(nodes[i],rec)
    const g=byContent.get(rec.aligned);if(g)g.push(rec);else byContent.set(rec.aligned,[rec])
  }
  return {records,byNode,byContent}
}
export function restoreTableStyles(serialized:string,layout:TableStyles,nodes:Element[]){
  const rows=hits(serialized),parts:string[]=[]
  if(rows.length!==nodes.length)return {text:serialized,ambiguous:layout.records.some(r=>r.original!==r.aligned||r.gap!==undefined)}
  const known=nodes.map(n=>layout.byNode.get(n))
  const used=new Set(known.filter((r):r is Rec=>!!r))
  const unknown=new Map<string,number[]>()
  rows.forEach((r,i)=>{if(!known[i]){const g=unknown.get(r.raw);if(g)g.push(i);else unknown.set(r.raw,[i])}})
  let ambiguous=false
  for(const [raw,ids] of unknown){
    const refs=layout.byContent.get(raw)?.filter(r=>!used.has(r))??[]
    if(!refs.length)continue // new table or deliberate content/alignment edit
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
    if(unchanged&&r.gap!==undefined){const n=neighbors(serialized,m);if(n.left===r.left&&n.gap===r.gap+1)prefix=prefix.slice(0,-1)}
    parts.push(prefix,unchanged?r.original:m.raw);end=m.at+m.raw.length
  })
  return {text:parts.join('')+serialized.slice(end),ambiguous}
}
