/** Joint placement in iframe CSS pixels. The preferred locations come from the
 * two existing anchor policies. No DOM access, source scanning or mutation. */
export type PopupRect={left:number;right:number;top:number;bottom:number}
type Point={x:number;y:number}
type Size={w:number;h:number}
type Pair={palette:Point;native:Point;kind:'natural'|'row'|'stack'|'offset'|'defer'}
const gap=8
const rect=(p:Point,s:Size):PopupRect=>({left:p.x,right:p.x+s.w,top:p.y,bottom:p.y+s.h})
const area=(a:PopupRect,b:PopupRect)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top))
const clip=(v:number,l:number,r:number)=>Math.max(l,Math.min(r,v))
const size=(r:PopupRect)=>({w:r.right-r.left,h:r.bottom-r.top})
const within=(a:PopupRect,v:PopupRect)=>a.left>=v.left-.02&&a.right<=v.right+.02&&a.top>=v.top-.02&&a.bottom<=v.bottom+.02
function apart(a:PopupRect,b:PopupRect,g=gap){return a.right+g<=b.left+.02||b.right+g<=a.left+.02||a.bottom+g<=b.top+.02||b.bottom+g<=a.top+.02}
const distance=(a:Point,b:Point)=>(a.x-b.x)**2+(a.y-b.y)**2
/**
 * Dock the two natural anchors by their overlapping projections. Keep the
 * already-clear axis exactly where it is. This policy runs before the
 * general obstacle solver, so the latter is still available when a real
 * form/viewport/selected-text constraint prevents alignment.
 */
function dockSelection(p:Point,s:Size,view:PopupRect,anchor:PopupRect,panel:PopupRect,
 guards:readonly PopupRect[],lane?:'left'|'right'):Pair|undefined{
 const original=rect(p,s),n={x:panel.left,y:panel.top},ns=size(panel)
 const xOverlap=Math.min(original.right,panel.right)-Math.max(original.left,panel.left)>.02
 const yOverlap=Math.min(original.bottom,panel.bottom)-Math.max(original.top,panel.top)>.02
 if(!xOverlap&&!yOverlap)return
 const anchors=[anchor,...guards]
 const anchorCover=area(original,anchor),nativeCover=area(panel,anchor)
 let best:Pair|undefined,score:number[]|undefined
 function consider(a:Point,b:Point,kind:'row'|'stack',pref:number[]){
  const pal=rect(a,s),nat=rect(b,ns)
  if(!within(pal,view)||!within(nat,view)||!apart(pal,nat))return
  // Preserve each panel's selected-text clearance separately. Native
  // controls already protected the checkboxes, rail and neighboring forms.
  const selected=area(pal,anchor),nativeSelected=area(nat,anchor)
  if(selected>anchorCover+.1||nativeSelected>nativeCover+.1)return
  if(guards.some(g=>area(pal,g)>area(original,g)+.1||area(nat,g)>area(panel,g)+.1))return
  const wrongLane=lane==='right'&&pal.left<anchor.right+gap||lane==='left'&&pal.right>anchor.left-gap
  const rank=[selected+nativeSelected,wrongLane?1:0,...pref,distance(p,a)+distance(n,b),distance(p,a)]
  if(!score||rank.some((v,j)=>v<score![j]&&rank.slice(0,j).every((x,k)=>x===score![k]))){
   score=rank;best={palette:a,native:b,kind}
  }
 }
 // Keep the already separated projection and its entire natural gap.
 // If nearly touching, preserve its direction and enlarge the gap to 8px.
 function separated(a:number,w:number,b:number,nw:number,lo:number,hi:number){
  const first=a<=b,space=first?b-a-w:a-b-nw
  if(space>=gap-.02)return [[a,b]] as const
  const span=w+gap+nw
  if(span>hi-lo+.02)return []
  const ax=first?0:nw+gap,bx=first?w+gap:0
  return [...new Set([a-ax,b-bx,lo,hi-span].map(t=>clip(t,lo,hi-span)))].map(t=>[t+ax,t+bx] as const)
 }
 const minRight=view.left+Math.max(s.w,ns.w),maxTop=view.bottom-Math.max(s.h,ns.h)
 const preferredRight=Math.max(original.right,panel.right)
 const rightEdges=new Set([preferredRight,original.right,panel.right,view.right,minRight])
 const tops=new Set([p.y,n.y,view.top,maxTop])
 // Candidate contact lines are limited to the same nearby guard rectangles
 // gathered by native anchoring. No additional DOM or document traversal.
 for(const g of anchors){
  for(const x of [g.left,g.left-gap,g.right+s.w,g.right+ns.w,g.right+gap+s.w,g.right+gap+ns.w])rightEdges.add(x)
  for(const y of [g.top-s.h,g.top-ns.h,g.top-gap-s.h,g.top-gap-ns.h,g.bottom,g.bottom+gap])tops.add(y)
 }
 const rights=minRight<=view.right+.02?[...new Set([...rightEdges].map(x=>clip(x,minRight,view.right)))]:[]
 if(xOverlap&&!yOverlap){
  for(const [y,ny] of separated(p.y,s.h,n.y,ns.h,view.top,view.bottom))for(const right of rights){
   consider({x:right-s.w,y},{x:right-ns.w,y:ny},'stack',[Math.abs(right-preferredRight)])
  }
  return best
 }
 if(yOverlap&&!xOverlap){
  if(maxTop>=view.top-.02)for(const [x,nx] of separated(p.x,s.w,n.x,ns.w,view.left,view.right)){
   for(const y0 of tops){
    const y=clip(y0,view.top,maxTop)
    consider({x,y},{x:nx,y},'row',[Math.abs(y-p.y)])
   }
  }
  return best
 }
 // The natural boxes intersect on both axes. Prefer a right-aligned
 // vertical stack; the native form retains its full size and order.
 const span=s.h+gap+ns.h
 if(span>view.bottom-view.top+.02)return
 for(const first of [p.y<=n.y,p.y>n.y]){
  const ay=first?0:ns.h+gap,by=first?s.h+gap:0
  const ys=new Set([p.y-ay,n.y-by,view.top,view.bottom-span])
  for(const g of anchors)
   for(const y of [g.top-s.h-ay,g.top-ns.h-by,g.bottom-ay,g.bottom-by,g.top-gap-s.h-ay,g.top-gap-ns.h-by,g.bottom+gap-ay,g.bottom+gap-by])ys.add(y)
  for(const right of rights)for(const t of ys){
   const y=clip(t,view.top,view.bottom-span)
   consider({x:right-s.w,y:y+ay},{x:right-ns.w,y:y+by},'stack',[Math.abs(right-preferredRight)])
  }
 }
 return best
}
export function placeSelectionPair(p:Point,s:Size,view:PopupRect,anchor:PopupRect,panel:PopupRect,
 nativeGuards:readonly PopupRect[]=[],lane?:'left'|'right'):Pair{
 const n={x:panel.left,y:panel.top},ns=size(panel),original=rect(p,s)
 const natural:Pair={palette:p,native:n,kind:'natural'}
 const docked=dockSelection(p,s,view,anchor,panel,nativeGuards,lane)
 if(docked)return docked
 if(apart(original,panel))return natural
 const baseCover=area(original,anchor)+area(panel,anchor)
 let best:Pair|undefined,score:number[]|undefined
 const consider=(a:Point,b:Point,kind:'row'|'stack'|'offset')=>{
  const pal=rect(a,s),nat=rect(b,ns)
  if(!within(pal,view)||!within(nat,view)||!apart(pal,nat))return
  // Native anchoring has already protected nearby task boxes, form fields
  // and the outline rail. Relocation must not introduce a new obstruction.
  if(nativeGuards.some(g=>area(nat,g)>area(panel,g)+.1||area(pal,g)>area(original,g)+.1))return
  const cover=area(pal,anchor)+area(nat,anchor)
  if(cover>baseCover+.1)return
  const wrongLane=lane==='right'&&pal.left<anchor.right+8||lane==='left'&&pal.right>anchor.left-8
  const rank=[Math.max(0,cover),kind==='row'?0:1,wrongLane?1:0,distance(p,a)+3*distance(n,b)]
  if(!score||rank.some((v,i)=>v<score![i]&&rank.slice(0,i).every((x,j)=>x===score![j]))){
   score=rank;best={palette:a,native:b,kind}
  }
 }
 // Try both orderings, not just "move the palette to the other side".
 // Snap-to-edge candidates let a pair translate as a unit on narrow panes.
 const rowW=s.w+gap+ns.w,rowH=Math.max(s.h,ns.h)
 if(rowW<=view.right-view.left+.02&&rowH<=view.bottom-view.top+.02){
  for(const order of [true,false]){
   const ax=order?0:ns.w+gap,bx=order?s.w+gap:0
   const xs=[n.x-bx,p.x-ax,anchor.right+gap,anchor.left-gap-rowW,view.left,view.right-rowW]
   const ys=[n.y,p.y,anchor.top-gap-rowH,anchor.bottom+gap,view.top,view.bottom-rowH]
   for(const x0 of new Set(xs))for(const y0 of new Set(ys)){
    const x=clip(x0,view.left,view.right-rowW),y=clip(y0,view.top,view.bottom-rowH)
    consider({x:x+ax,y},{x:x+bx,y},'row')
   }
  }
 }
 const packH=s.h+gap+ns.h
 if(packH<=view.bottom-view.top+.02){
  for(const first of [true,false]){
   const ay=first?0:ns.h+gap,by=first?s.h+gap:0
   const ys=[n.y-by,p.y-ay,anchor.top-gap-packH,anchor.bottom+gap,view.top,view.bottom-packH]
   const xs=(x:number,w:number)=>new Set([x,anchor.right+gap,anchor.left-gap-w,view.left,view.right-w].map(v=>clip(v,view.left,view.right-w)))
   for(const y0 of new Set(ys)){
    const y=clip(y0,view.top,view.bottom-packH)
    for(const x of xs(p.x,s.w))for(const nx of xs(n.x,ns.w))consider({x,y:y+ay},{x:nx,y:y+by},'stack')
   }
  }
 }
 if(!best){
  // The selection can divide a narrow viewport into two usable regions,
  // or neighboring checkboxes can leave isolated pockets. Being unable to
  // dock with an exact 8px gap is not proof that both controls cannot fit.
  // Candidate boundaries of axis-aligned boxes suffice for zero coverage.
  // Compare native extrema instead of testing the Cartesian product of
  // both position grids. This exceptional path is never used on hover.
  const obstacles=[anchor,...nativeGuards]
  const slots=(z:Size,initial:Point)=>{
   const orig=rect(initial,z),xs=new Set([view.left,view.right-z.w,initial.x]),ys=new Set([view.top,view.bottom-z.h,initial.y])
   for(const g of obstacles){xs.add(g.left-z.w);xs.add(g.right);ys.add(g.top-z.h);ys.add(g.bottom)}
   const out:Point[]=[]
   for(const x of xs)for(const y of ys){
    const b={left:x,right:x+z.w,top:y,bottom:y+z.h}
    if(within(b,view)&&obstacles.every(g=>area(g,b)<=area(g,orig)+.1))out.push({x,y})
   }
   return out
  }
  const nativeSlots=slots(ns,n),extreme:Point[]=[]
  if(nativeSlots.length){
   for(const [axis,sign] of [['x',1],['x',-1],['y',1],['y',-1]] as const){
    extreme.push(nativeSlots.reduce((a,b)=>b[axis]*sign<a[axis]*sign||b[axis]===a[axis]&&distance(b,n)<distance(a,n)?b:a))
   }
   const natives=new Set([n,...extreme])
   for(const pal of slots(s,p))for(const nat of natives)consider(pal,nat,'offset')
  }
 }
 return best??{...natural,kind:'defer'}
}

/** Scrollable type menu. Each candidate is the longest contiguous free
 * vertical interval in a given lane; never put a form or menu underneath it. */
export function placeTypeMenu(tool:PopupRect,row:PopupRect,w:number,h:number,view:PopupRect,
 selection?:PopupRect,native?:PopupRect){
 const g=6
 let best:{x:number;y:number;h:number;side:'left'|'right'|'above'|'below'}|undefined,score:number[]|undefined
 const wanted=Math.max(1,Math.min(h,view.bottom-view.top))
 const candidate=(x:number,t:number,b:number,side:'left'|'right'|'above'|'below')=>{
  if(x<view.left-.02||x+w>view.right+.02||b-t<Math.min(34,wanted))return
  const mh=Math.min(wanted,b-t)
  const ideal=side==='above'?tool.top-g-mh:side==='below'?tool.bottom+g:(row.top+row.bottom-mh)/2
  for(const v of [ideal,selection?.bottom??ideal,(selection?.top??ideal)-mh]){
   const y=clip(v,t,b-mh),r=rect({x,y},{w,h:mh})
   if(!apart(r,tool,g)||native&&!apart(r,native,g))continue
   const rank=[mh>=Math.min(wanted,112)?0:1,selection?area(r,selection):0,wanted-mh,side==='right'?0:side==='left'?1:2,Math.abs(y-ideal)]
   if(!score||rank.some((v,i)=>v<score![i]&&rank.slice(0,i).every((z,j)=>z===score![j]))){score=rank;best={x,y,h:mh,side}}
  }
 }
 const lanes=([['right',tool.right+g,view.top,view.bottom],['left',tool.left-g-w,view.top,view.bottom],
  ['below',clip(tool.left,view.left,view.right-w),tool.bottom+g,view.bottom],['above',clip(tool.left,view.left,view.right-w),view.top,tool.top-g]] as const)
 for(const [side,x,t,b] of lanes){
  if(native&&x<native.right+g&&x+w>native.left-g){
   candidate(x,t,Math.min(b,native.top-g),side);candidate(x,Math.max(t,native.bottom+g),b,side)
  }else candidate(x,t,b,side)
 }
 return best
}
