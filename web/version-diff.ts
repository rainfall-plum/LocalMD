import { diffLines } from 'diff'

/** Keep shared lines neutral even when a long version needs a bounded diff.
 * All parts are views of the display text; this function never edits Markdown. */
export function compareVersions(before:string,after:string) {
  type Part={value:string;added:boolean;removed:boolean}
  const parts:Part[]=[]
  const push=(value:string,added=false,removed=false)=>{if(value)parts.push({value,added,removed})}
  if(before===after){push(before);return {parts,approximate:false}}
  const n=Math.min(before.length,after.length)
  let head=0,tail=0
  while(head<n&&before.charCodeAt(head)===after.charCodeAt(head))head++
  // Only entire common lines are outside the change. This also keeps a CRLF intact.
  head=head?before.lastIndexOf('\n',head-1)+1:0
  while(tail<n-head&&before.charCodeAt(before.length-tail-1)===after.charCodeAt(after.length-tail-1))tail++
  const aStart=before.length-tail,bStart=after.length-tail
  if(tail&&(!(aStart===0||before[aStart-1]==='\n')||!(bStart===0||after[bStart-1]==='\n'))){
    const lineEnd=before.indexOf('\n',aStart)
    tail=lineEnd<0?0:before.length-lineEnd-1
  }
  const old=before.slice(head,before.length-tail),next=after.slice(head,after.length-tail)
  push(before.slice(0,head))
  let approximate=false
  if(!old||!next){push(old,false,true);push(next,true)}
  else{
    const precise=old.length+next.length<1_000_000 ? diffLines(old,next,{timeout:120,maxEditLength:1200}):undefined
    if(precise)for(const p of precise)push(p.value,!!p.added,!!p.removed)
    else {approximate=true;push(old,false,true);push(next,true)}
  }
  if(tail)push(before.slice(before.length-tail))
  return {parts,approximate}
}
