/** Narrow geometry policy for an actual native task-list action strip.
 * Coordinates are iframe CSS pixels; all bounds are already inset from the
 * pane and outline rail. A candidate must fit its complete interactive row.
 * An unavailable lane is safer than clipping a destructive action across a
 * task checkbox. Ordinary context strips and property forms use their old
 * layout independently. */
export type TaskStripRect=Readonly<{left:number;right:number;top:number;bottom:number}>
type Anchor=TaskStripRect&{lineCenter:number}
type Size=Readonly<{width:number;height:number}>
export type TaskStripPlacement=Readonly<{side:'beside'|'above'|'below';x:number;y:number;room:number}>
const gap=6
const clip=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max))
const finiteRect=(r:TaskStripRect)=>[r.left,r.right,r.top,r.bottom].every(Number.isFinite)&&r.right>=r.left&&r.bottom>=r.top
const intersects=(a:TaskStripRect,b:TaskStripRect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top

export function placeTaskStrip(view:TaskStripRect,anchor:Anchor,panel:Size,checkboxes:readonly TaskStripRect[]):TaskStripPlacement|undefined{
  const {left,right,top,bottom}=view,{width,height}=panel
  if(!finiteRect(view)||!finiteRect(anchor)||!Number.isFinite(anchor.lineCenter)||!Number.isFinite(width)||!Number.isFinite(height)||
     width<=0||height<=0||width>right-left||height>bottom-top)return
  // Only the caller's bounded real checkbox rectangles; no guessed list
  // indentation or whole-document search.
  if(!checkboxes.length||checkboxes.some(r=>!finiteRect(r)))return
  const obstacles=checkboxes.map(r=>({left:r.left-gap,right:r.right+gap,top:r.top-gap,bottom:r.bottom+gap}))
  const safe=(x:number,y:number)=>x>=left&&x+width<=right&&y>=top&&y+height<=bottom&&
    !obstacles.some(r=>intersects(r,{left:x,right:x+width,top:y,bottom:y+height}))
  const centred=clip(anchor.lineCenter-height/2,top,bottom-height)
  // Retain the usual right then left side lanes, but use the actual task
  // hit target as part of the anchor rather than its containing LI's box.
  for(const x of [anchor.right+gap,anchor.left-gap-width])
    if(safe(x,centred))return {side:'beside',x,y:centred,room:height}

  // A full horizontal strip can move above/below the selected line. Try
  // the familiar right-edge dock first; nearby checkbox edges offer small
  // bounded alternative lanes. Never clip a rejected candidate back across
  // the anchor.
  const xs=[...new Set([right-width,left,...obstacles.flatMap(r=>[r.right,r.left-width])])]
    .filter(x=>x>=left&&x+width<=right).sort((a,b)=>b-a)
  const aboveMax=Math.min(bottom,anchor.top-gap)-height,belowMin=Math.max(top,anchor.bottom+gap)
  for(const x of xs){
    const relevant=obstacles.filter(r=>r.left<x+width&&r.right>x)
    const up=[aboveMax,...relevant.map(r=>r.top-height)].filter(y=>y<=aboveMax&&safe(x,y)).sort((a,b)=>b-a)[0]
    if(up!==undefined)return {side:'above',x,y:up,room:height}
    const down=[belowMin,...relevant.map(r=>r.bottom)].filter(y=>y>=belowMin&&safe(x,y)).sort((a,b)=>a-b)[0]
    if(down!==undefined)return {side:'below',x,y:down,room:height}
  }
}
