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

export type SelectionPair={toolbar:Rect;panel:Rect}
// Both boxes belong to the same live selection, even if the native strip
// was independently docked at the far side of the viewport. Try a single
// nearby aligned row; preserve the palette's original anchor whenever
// possible, then shift the row only far enough to clear real obstacles.
export function pairSelectionPanels(view:Rect,selection:Rect,toolbar:Rect,strip:Rect,obstacles:readonly Rect[],sideLane?:'left'|'right'):SelectionPair|undefined{
 const w=toolbar.right-toolbar.left,h=toolbar.bottom-toolbar.top,sw=strip.right-strip.left,gap=6
 if(w<=0||h<=0||sw<=0||strip.bottom-strip.top>h+.5||w+sw+gap>view.right-view.left||h>view.bottom-view.top)return
 const clamp=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,x))
 const rect=(x:number,y:number,width:number)=>({left:x,right:x+width,top:y,bottom:y+h})
 const barCoverage=area(toolbar,selection),stripCoverage=area(strip,selection)
 const safe=(palette:Rect,panel:Rect)=>[palette,panel].every(r=>r.left>=view.left&&r.right<=view.right&&r.top>=view.top&&r.bottom<=view.bottom)&&
  (palette.right+gap<=panel.left||panel.right+gap<=palette.left)&&
  area(palette,selection)<=barCoverage+.01&&area(panel,selection)<=stripCoverage+.01&&
  !obstacles.some(r=>area(palette,r)>area(toolbar,r)+.01||area(panel,r)>area(strip,r)+.01)
 // If both horizontal lanes already fit, only adjust the native panel's
 // top/height. In a wide document don't drag a familiar distant control
 // unnecessarily across the reading column.
 const aligned=rect(strip.left,toolbar.top,sw)
 if(safe(toolbar,aligned))return {toolbar,panel:aligned}
 let best:SelectionPair|undefined,bestScore=Infinity
 for(const side of ['right','left'] as const){
  const dx=side==='right'?w+gap:-sw-gap
  const lo=view.left+(side==='left'?sw+gap:0),hi=view.right-w-(side==='right'?sw+gap:0)
  const xs=[toolbar.left,strip.left-dx,lo,hi,selection.right+16,selection.left-w-16,selection.right+16-dx,selection.left-sw-16-dx]
  const ys=[toolbar.top,strip.top,view.top,view.bottom-h,selection.top-h-14,selection.bottom+14]
  for(const r of obstacles){
   // Bounded real hit boxes, not content scans. Their edges yield
   // alternative lanes if a narrow viewport cannot preserve the anchor.
   xs.push(r.left-w-gap,r.right+gap,r.left-sw-gap-dx,r.right+gap-dx)
   ys.push(r.top-h-gap,r.bottom+gap)
  }
  for(const x of new Set(xs.map(x=>clamp(x,lo,hi))))for(const y of new Set(ys.map(y=>clamp(y,view.top,view.bottom-h)))){
   const palette=rect(x,y,w),panel=rect(x+dx,y,sw)
   if(!safe(palette,panel))continue
   const sideBreak=sideLane&&(sideLane==='right'?x<selection.right+16:palette.right>selection.left-16)?1:0
   const topBreak=sideLane&&y>selection.top+1?1:0
   // Preserve legacy side-lane and leading-line alignment as first
   // priority, then minimize palette movement. Native strip displacement
   // is only a tie breaker: it may have started a screen-width away.
   const score=(sideBreak+topBreak)*1e12+(Math.abs(x-toolbar.left)+Math.abs(y-toolbar.top)*2)*1e5+Math.abs(panel.left-strip.left)+Math.abs(y-strip.top)
   if(score<bestScore){best={toolbar:palette,panel};bestScore=score}
  }
 }
 return best
}
