/** Iframe CSS pixels. Only invoked when the native property panel intersects
 * the normal selection palette position; no document or AST lookups. */
type Rect={left:number;right:number;top:number;bottom:number}
type Point={x:number;y:number}
type Size={w:number;h:number}
export type SelectionObstacle={box:Rect;soft:boolean}
const area=(a:Rect,b:Rect)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top))
export function avoidSelectionObstacle(p:Point,size:Size,view:Rect,anchor:Rect|undefined,obstacle:SelectionObstacle|undefined,sideLane?:'left'|'right'):Point{
 if(!obstacle)return p
 const {w,h}=size,{box,soft}=obstacle,gap=6
 const rect=(x:number,y:number)=>({left:x,right:x+w,top:y,bottom:y+h})
 const padded={left:box.left-gap,right:box.right+gap,top:box.top-gap,bottom:box.bottom+gap}
 const original=rect(p.x,p.y)
 if(!area(original,padded))return p
 // Never trade additional selected-text coverage for a clear action strip.
 const allowed=anchor?area(original,anchor):0
 const xs=[p.x,padded.left-w,padded.right],ys=[p.y,padded.top-h,padded.bottom]
 if(anchor){xs.push(anchor.left-w-gap,anchor.right+gap);ys.push(anchor.top-h-gap,anchor.bottom+gap)}
 // Multiline selections retain their side lane and leading-line alignment
 // whenever a horizontal nudge can clear the actual obstacle. Crossing the
 // selection or moving away vertically is a last resort, not a default.
 if(sideLane&&anchor){
  let candidate=p
  let nearest=soft?48:Infinity
  for(const x of xs){
   if(x<view.left||x+w>view.right||p.y<view.top||p.y+h>view.bottom)continue
   if(sideLane==='right'?x<anchor.right+16:x+w>anchor.left-16)continue
   const d=Math.abs(p.x-x)
   if(d<nearest&&!area(rect(x,p.y),padded)){candidate={x,y:p.y};nearest=d}
  }
  if(candidate!==p)return candidate
 }
 let best=p,distance=soft?48**2:Infinity
 for(const x of xs)for(const y of ys){
  if(x<view.left||y<view.top||x+w>view.right||y+h>view.bottom)continue
  const next=rect(x,y),d=(x-p.x)**2+(y-p.y)**2
  if(d<distance&&!area(next,padded)&&(!anchor||area(next,anchor)<=allowed)){best={x,y};distance=d}
 }
 return best
}

// Pair only genuine side-by-side neighbours. A vertical stack, distant
// strip or extended property form must never become a same-height column.
export function pairCompactStrip(view:Rect,selection:Rect,toolbar:Rect,strip:Rect):Rect|undefined{
 const gap=Math.max(strip.left-toolbar.right,toolbar.left-strip.right)
 if(gap<0||gap>16||Math.min(toolbar.bottom,strip.bottom)<=Math.max(toolbar.top,strip.top)||
    strip.bottom-strip.top>toolbar.bottom-toolbar.top)return
 const next={left:strip.left,right:strip.right,top:toolbar.top,bottom:toolbar.bottom}
 if(next.left<view.left||next.right>view.right||next.top<view.top||next.bottom>view.bottom||
    area(next,selection)>area(strip,selection))return
 return next
}
