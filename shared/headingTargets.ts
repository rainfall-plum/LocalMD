/** Used by both Markdown TOC generation and live editor anchor navigation. */
export const headingKey=(text:string)=>text.trim().normalize('NFC').toLowerCase()

export function headingTargets(items:readonly {title:string;explicit?:string|null}[]) {
  const reserved=new Map<string,number>()
  const explicit=items.map(({explicit},i)=>{
    const id=headingKey((explicit??'').replace(/^\s*#/, ''))
    if(!id||reserved.has(id))return ''
    reserved.set(id,i)
    return id
  })
  const used=new Set<string>(),suffix=new Map<string,number>()
  return items.map(({title},i)=>{
    const base=headingKey(title).replace(/[^\p{L}\p{M}\p{N}\s_-]/gu,'').replace(/\s+/g,'-')
    let natural=''
    if(base){
      let n=suffix.get(base)??0
      natural=n?base+'-'+n:base
      while(used.has(natural)||(reserved.has(natural)&&reserved.get(natural)!==i))natural=base+'-'+(++n)
      used.add(natural);suffix.set(base,n+1)
    }
    return {id:explicit[i]||natural,natural}
  })
}
