/** Identity is local to one editor document. Ambiguous candidates never steal
 * another candidate's view state. Match indexes are built once per pass. */
export type FoldIdentity={title:string;hint:string}
export function linkUnique<A extends FoldIdentity,B extends FoldIdentity>(old:readonly A[],next:readonly B[],
  matches:Map<B,A>,used:Set<A>,signature:(row:FoldIdentity)=>string|undefined){
  const index=<T extends FoldIdentity>(rows:readonly T[],free:(row:T)=>boolean)=>{
    const map=new Map<string,T[]>()
    for(const row of rows){if(!free(row))continue;const key=signature(row);if(key===undefined)continue
      let group=map.get(key);if(!group){group=[];map.set(key,group)}group.push(row)}
    return map
  }
  const a=index(old,row=>!used.has(row)), b=index(next,row=>!matches.has(row))
  for(const [key,group] of b){const prior=a.get(key);if(group.length===1&&prior?.length===1){
    matches.set(group[0],prior[0]);used.add(prior[0])
  }}
}
/** Only safe across a presentation change with the same count. Truly identical
 * siblings have no source-level distinction. Do not guess after insertion. */
export function linkIdenticalPresentation<A extends FoldIdentity,B extends FoldIdentity>(old:readonly A[],next:readonly B[],
  matches:Map<B,A>,used:Set<A>){
  const key=(r:FoldIdentity)=>JSON.stringify([r.title,r.hint])
  const a=new Map<string,A[]>(),b=new Map<string,B[]>()
  for(const row of old){if(used.has(row))continue;const k=key(row),g=a.get(k)??[];g.push(row);a.set(k,g)}
  for(const row of next){if(matches.has(row))continue;const k=key(row),g=b.get(k)??[];g.push(row);b.set(k,g)}
  for(const [k,g] of b){const p=a.get(k);if(!p||p.length!==g.length)continue
    for(let i=0;i<g.length;i++){matches.set(g[i],p[i]);used.add(p[i])}}
}