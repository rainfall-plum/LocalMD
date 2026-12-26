// Recognize a compact run of unambiguous list headers only. Never reserialize
// the source (would rewrite user formatting), and never treat list-looking
// examples inside a fence/HTML block as structural items.
type Plan={from:number;to:number;insert:string;start:number;end:number}
type Row={from:number;text:string;indent:number;marker:string;type:string;width:number;parent?:Row}
const marker=/^( *)([-+*]|\d{1,9}[.)])( {1,4})(?=\S|$)/
// Keep literal examples and loose/multiline Markdown in ordinary source mode.
const plainStart=/^(?:\[[ xX]\] *)?(?:$|[\p{L}\p{N}]|(?=[*_~`].*?[\p{L}\p{N}]))/u
const lineStart=(text:string,i:number)=>i?text.lastIndexOf('\n',i-1)+1:0
const lineEnd=(text:string,i:number)=>{const j=text.indexOf('\n',i);return j<0?text.length:j}
export function planSourceList(text:string,start:number,end:number,outdent:boolean,render?:(s:string)=>string):Plan|null|undefined{
  // undefined -> ordinary source Tab; null -> real list structural boundary.
  const at=lineStart(text,start),initial=text.slice(at,lineEnd(text,at))
  if(!marker.test(initial))return
  let lo=at,hi=lineEnd(text,at)
  while(lo){const prev=lineStart(text,lo-1);if(!marker.test(text.slice(prev,lo-1)))break;lo=prev;if(at-lo>65536)return}
  while(hi<text.length){const next=lineEnd(text,hi+1);if(!marker.test(text.slice(hi+1,next)))break;hi=next;if(hi-lo>65536)return}
  const last=end>start&&text[end-1]==='\n'?end-1:end
  if(last>hi || (lo&&text.slice(lineStart(text,lo-1),lo-1).trim()))return
  // Loose/lazy continuations may belong to the final item: leave them to
  // the ordinary source editor rather than splitting a subtree by guessing.
  const rest=text.slice(hi);if(/^\n[^\s]/.test(rest)||/^\n(?:[ \t]*\n)*[ \t]+\S/.test(rest))return
  const compact=text.slice(lo,hi)
  if(compact.includes('<!--')||compact.includes('```')||compact.includes('~~~'))return
  const rows:Row[]=[],stack:Row[]=[]
  let pos=lo,first=-1,through=-1
  for(const raw of compact.split('\n')){
    const m=marker.exec(raw)!
    if(!plainStart.test(raw.slice(m[0].length)))return
    const indent=m[1].length, type=m[2].slice(-1)
    while(stack.length&&stack.at(-1)!.indent>=indent)stack.pop()
    const parent=stack.at(-1)
    if(parent?indent!==parent.indent+parent.width:indent!==0)return
    const row={from:pos,text:raw,indent,marker:m[2],type,width:m[2].length+m[3].length,parent}
    if(pos===at)first=rows.length
    if(pos<=last)through=rows.length
    rows.push(row);stack.push(row);pos+=raw.length+1
  }
  const a=rows[first],z=rows[through]
  if(!a||!z)return
  // An earlier raw HTML block, YAML fence, fenced code, or math block can
  // contain blank lines and text that looks exactly like a standalone list.
  // Only for such documents ask the live parser for a local text witness.
  if(/(?:`{3}|~{3}|<|\$\$)|^(?:---|\+\+\+)[ \t]*\n/.test(text.slice(0,lo))){
    if(!render||text.length>131072)return
    const token='LMDListWitnessX';if(text.includes(token))return
    const idx=a.from+a.indent+a.width+(a.text.slice(a.indent+a.width).match(/^\[[ xX]\] +/)?.[0].length??0)
    try{
      const doc=JSON.parse(render(text.slice(0,idx)+token+text.slice(idx)))
      type N={Type:string;Data?:string;Children?:N[]}
      function inItem(n:N):boolean{
        const child=n.Children??[]
        if(n.Type==='NodeListItem' && child.some(p=>p.Type==='NodeParagraph'&&p.Children?.some(t=>t.Type==='NodeText'&&t.Data?.includes(token))))return true
        return child.some(inItem)
      }
      if(!inItem(doc))return
    }catch{return}
  }
  if(z.parent!==a.parent || z.type!==a.type)return
  let limit=through+1
  while(limit<rows.length&&rows[limit].indent>a.indent)limit++
  for(let i=first;i<limit;i++)if(rows[i].indent<a.indent||(rows[i].indent===a.indent&&(rows[i].parent!==a.parent||rows[i].type!==a.type)))return
  let prev=first-1
  while(prev>=0&&rows[prev].indent>a.indent)prev--
  const before=rows[prev],parent=a.parent
  if(outdent?!parent:!before||before.parent!==a.parent||before.type!==a.type)return null
  const delta=outdent?-parent!.width:before.width, ordered=(r:Row)=>r.type==='.'||r.type===')'
  const newType=outdent?parent!:a
  let ordinal=outdent?(parseInt(parent!.marker,10)||0)+1:1
  if(!outdent){ // Append after an existing child list of the same kind.
    for(let i=prev+1;i<first;i++)if(rows[i].parent===before)
      ordinal=rows[i].type===a.type?(parseInt(rows[i].marker,10)||0)+1:1
  }
  const selectedCount=rows.slice(first,limit).filter(r=>r.indent===a.indent).length
  if(ordered(newType)&&ordinal+selectedCount-1>999999999)return null
  let newStart=start,newEnd=end,childWidthChange=0,tailWidthChange=0
  // When the promoted marker is wider (e.g. "- " -> "10. "), its own
  // descendants AND the remaining siblings adopted by it must move with it.
  const normalLimit=limit
  if(outdent)while(limit<rows.length&&rows[limit].indent>=a.indent)limit++
  // Renumber only a consecutive, authored sibling sequence. Repeated "1."
  // markers, deliberately skipped numbers, and unrelated lists are untouched.
  const rewrites=new Map<Row,{marker?:string;shift:number}>()
  const origin=outdent?parent!:z
  let expected=Number.parseInt(origin.marker,10)+1
  const countDelta=outdent?selectedCount:-selectedCount
  if(ordered(origin))while(limit<rows.length){
    const sib=rows[limit]
    if(sib.parent!==origin.parent||sib.type!==origin.type||Number.parseInt(sib.marker,10)!==expected)break
    const number=expected+countDelta
    if(number<0||number>999999999)break
    const marker=String(number)+sib.type
    rewrites.set(sib,{marker,shift:0});expected++;limit++
    while(limit<rows.length&&rows[limit].indent>sib.indent){
      rewrites.set(rows[limit],{shift:marker.length-sib.marker.length});limit++
    }
  }
  const moved=rows.slice(first,limit).map((r,index)=>{
    const rewrite=rewrites.get(r),tail=first+index>=normalLimit
    const top=!tail&&r.indent===a.indent
    const oldPrefix=' '.repeat(r.indent)+(top||rewrite?.marker?r.marker:'')
    const newMarker=!top?'':ordered(newType)?String(ordinal++)+newType.type:newType.marker
    if(top){
      childWidthChange=newMarker.length-r.marker.length
      if(parent)tailWidthChange=r.width+childWidthChange-parent.width
    }
    const newIndent=tail?r.indent+tailWidthChange:r.indent+delta+(top?0:childWidthChange)
    const replacement=rewrite?' '.repeat(r.indent+rewrite.shift)+(rewrite.marker??''):' '.repeat(newIndent)+newMarker
    const shift=(n:number)=>n<=r.from?0:n<r.from+oldPrefix.length?Math.min(replacement.length,n-r.from)-(n-r.from):replacement.length-oldPrefix.length
    newStart+=shift(start);newEnd+=shift(end)
    return replacement+r.text.slice(oldPrefix.length)
  })
  return {from:a.from,to:rows[limit-1].from+rows[limit-1].text.length,insert:moved.join('\n'),start:newStart,end:newEnd}
}
