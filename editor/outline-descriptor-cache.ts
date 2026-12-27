// A bounded, read-only cache of live top-level heading *display* tuples.
// It is neither a Markdown AST nor a source edit/range/permission witness.
export type OutlineDescriptor=readonly [number,string,string]
export type OutlineProjectionStamp=Readonly<{
  document:object; epoch:number; revision:number; dialect:string; authority:string|undefined; eligible:boolean
}>
const HEADING='h1,h2,h3,h4,h5,h6'
// A separate attribute observer is not worthwhile for ordinary small notes.
// The measured opportunity is in dense outlines (128/384 top-level H).
const MIN_DIRECT=16, LIMIT=1024, TEXT_LIMIT=256*1024, RECORD_LIMIT=4096, DEPTH_LIMIT=128
type Surface={pane:HTMLElement;stamp:OutlineProjectionStamp}
const sameScope=(a:OutlineProjectionStamp,b:OutlineProjectionStamp)=>
  a.document===b.document&&a.epoch===b.epoch&&a.dialect===b.dialect&&a.authority===b.authority
export class OutlineDescriptorCache {
  private surface?:Surface
  private entries=new Map<HTMLElement,OutlineDescriptor>()
  // IR may mutate a heading's class, replace that same H, and deliver the
  // separate attribute notification after the root childList observer.
  // Keep only proof of actual retired direct H until the next resolve.
  private retired=new WeakSet<HTMLElement>()
  private attributes?:MutationObserver
  constructor(private readonly root:HTMLElement){}
  reset(){
    this.attributes?.disconnect();this.attributes=undefined
    this.surface=undefined;this.entries.clear();this.retired=new WeakSet()
  }
  // The presentation's existing childList/characterData observer invokes
  // this on every delivered batch, including records drained before a
  // synchronous rebuild. Never take ownership of the other observer's work.
  invalidate(records:readonly MutationRecord[]){
    const s=this.surface
    if(!s||!this.entries.size||!records.length)return
    const {pane}=s
    if(!this.root.contains(pane)){this.reset();return}
    if(records.length>RECORD_LIMIT){this.entries.clear();return}
    // Detach/reparent may leave a record's target disconnected by delivery
    // time. First collect actual removals and invalidate their exact former
    // owners below; only suppress detached records covered by such a removal.
    const removed=new Set<Node>()
    let changedNodes=0
    for(const r of records)if(r.type==='childList'){
      // Check both lists before iterating: a single large insertion or
      // replacement is bounded even when the MutationRecord count is one.
      changedNodes+=r.addedNodes.length+r.removedNodes.length
      if(changedNodes>RECORD_LIMIT){this.entries.clear();return}
      for(const n of r.removedNodes){
        removed.add(n)
        if(r.target===pane&&n instanceof HTMLElement&&n.matches(HEADING))this.retired.add(n)
      }
    }
    const knownRemoval=(target:Node)=>{
      let cur:Node|null=target
      for(let depth=0;cur&&depth<DEPTH_LIMIT;depth++,cur=cur.parentNode)
        if(removed.has(cur))return true
      return false
    }
    for(const r of records){
      const target=r.target instanceof Element?r.target:r.target.parentElement
      if(target&&pane.contains(target)){
        let owner:Element=target,depth=0
        while(owner!==pane&&owner.parentElement&&owner.parentElement!==pane){
          if(++depth>DEPTH_LIMIT){this.entries.clear();return}
          owner=owner.parentElement
        }
        if(owner instanceof HTMLElement&&owner.parentElement===pane&&owner.matches(HEADING))this.entries.delete(owner)
        if(target===pane&&r.type==='attributes'){this.entries.clear();return}
      }else if(target&&this.root.contains(target)){
        // Root/toolbar or inactive pane. The active surface is checked each
        // resolve, and ancestor changes cannot change a direct heading tuple.
      }else{
        const prior=target?.closest<HTMLElement>(HEADING)
        if(prior&&this.entries.has(prior))this.entries.delete(prior)
        else if(r.type==='attributes'&&prior&&!prior.isConnected&&this.retired.has(prior)){
          // The root observer already proved this exact direct H retired.
          // The later class/ID record cannot affect any still-live heading.
          this.entries.delete(prior)
        }else if(!knownRemoval(r.target)){this.entries.clear();return}
      }
      if(r.type==='childList'){
        for(const nodes of [r.addedNodes,r.removedNodes])for(const n of nodes){
          if(n===pane||n.contains(pane)){this.entries.clear();return}
          // A cached heading was a direct pane child. Moving it into any
          // wrapper necessarily removes that direct heading, observed by
          // the existing root childList observer. Never scan a new subtree
          // to discover descendants, which are not cached in the first place.
          if(n instanceof HTMLElement&&n.matches(HEADING))this.entries.delete(n)
        }
      }
    }
  }
  private observe(pane:HTMLElement,stamp:OutlineProjectionStamp){
    this.reset()
    this.surface={pane,stamp}
    // Child/text records are already observed by presentation. Only lookup
    // attributes that headingTitle/explicitHeadingId actually inspect.
    this.attributes=new MutationObserver(records=>this.invalidate(records))
    this.attributes.observe(pane,{subtree:true,attributes:true,attributeFilter:['class','data-type','data-id','data-lmd-heading-id']})
  }
  resolve(pane:HTMLElement|null,headings:readonly HTMLElement[],stamp:OutlineProjectionStamp|undefined,describe:(h:HTMLElement)=>OutlineDescriptor):OutlineDescriptor[]{
    if(!pane||!stamp?.eligible||!stamp.authority||!Number.isSafeInteger(stamp.revision)||stamp.revision<0||
      !Number.isSafeInteger(stamp.epoch)||!this.root.contains(pane)||headings.length>LIMIT){
      this.reset();return headings.map(describe)
    }
    let direct=0
    for(const h of headings)if(h.parentElement===pane&&h.matches(HEADING)&&++direct>=MIN_DIRECT)break
    if(direct<MIN_DIRECT){this.reset();return headings.map(describe)}
    const old=this.surface
    if(!old||old.pane!==pane||!sameScope(old.stamp,stamp)||stamp.revision<old.stamp.revision||stamp.revision>old.stamp.revision+1)
      this.observe(pane,stamp)
    else old.stamp=stamp
    // The caller just drained the existing root observer. Also drain the
    // attribute observer before reading, including within the same JS task.
    const pending=this.attributes?.takeRecords()
    if(pending?.length)this.invalidate(pending)
    // Attribute records are now drained. Do not carry even weak retirement
    // provenance to another projection resolution.
    this.retired=new WeakSet()
    if(!this.surface)return headings.map(describe)
    const next=new Map<HTMLElement,OutlineDescriptor>(),result:OutlineDescriptor[]=[]
    let textBudget=0,keep=true
    for(const h of headings){
      // FoldedHeadingToken depends on the surrounding LI and body.
      // Only direct children of the current pane have a self-contained
      // display descriptor; every nested or otherwise unusual node uses
      // the original function, with no cache-based editing permission.
      if(!keep||h.parentElement!==pane||!h.matches(HEADING)){
        result.push(describe(h));continue
      }
      const value=this.entries.get(h)??Object.freeze(describe(h))
      result.push(value)
      textBudget+=value[1].length+value[2].length
      if(textBudget>TEXT_LIMIT){keep=false;next.clear()}else next.set(h,value)
    }
    // The exact live heading order/selection remains owned by presentation.
    // Cache only currently discovered nodes; don't retain removed headings.
    if(keep)this.entries=next
    else this.reset()
    return result
  }
}
