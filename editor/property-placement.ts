/** Geometry policy for property forms only, in the editor iframe's CSS pixels. */
type Rect = Readonly<{left:number;right:number;top:number;bottom:number}>
type Size = Readonly<{width:number;height:number}>
type Anchor = Rect & {lineCenter:number;selection:boolean}
type Placement = {side:'beside'|'below'|'above';x:number;y:number;room:number}

const inset=12, frameMargin=6, verticalGap=14, comfortableScrollRoom=72, minFieldRoom=32
export const propertyInlineSize=(view:Rect)=>Math.max(1,view.right-view.left-inset*2)
export const propertySideGap=(view:Rect)=>Math.min(40,Math.max(20,(view.right-view.left)*.025))
const intersects=(a:Rect,b:Rect)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top

/** List unobstructed intervals without ever crossing a sibling's hit-target. */
function gaps(left:number,right:number,top:number,bottom:number,obstacles:readonly Rect[]) {
  const clear:{top:number;bottom:number}[]=[]
  if(bottom<=top)return clear
  let start=top
  for(const box of obstacles.filter(o=>o.left<right&&o.right>left&&o.top<bottom&&o.bottom>top).sort((a,b)=>a.top-b.top)){
    const end=Math.min(bottom,box.top)
    if(end>start)clear.push({top:start,bottom:end})
    start=Math.max(start,box.bottom)
    if(start>=bottom)return clear
  }
  if(start<bottom)clear.push({top:start,bottom})
  return clear
}

export function placeProperty(view:Rect,anchor:Anchor,panel:Size,obstacles:readonly Rect[]):Placement|undefined {
  const left=view.left+inset,right=view.right-inset
  const top=view.top+frameMargin,bottom=view.bottom-frameMargin
  if(right<=left||bottom<=top)return
  const width=Math.min(panel.width,right-left),height=panel.height
  // A familiar right edge is easier to find than a form that drifts with
  // each short title. Shift right only to preserve the content clearance.
  const preferredInset=Math.min(56,Math.max(24,(view.right-view.left)*.035))
  const besideX=Math.max(left,anchor.right+propertySideGap(view),view.right-preferredInset-width)
  const sideHeight=Math.min(height,bottom-top)
  const besideY=Math.max(top,Math.min(bottom-sideHeight,anchor.lineCenter-sideHeight/2))
  if(besideX+width<=right && !obstacles.some(o=>intersects(o,{left:besideX,right:besideX+width,top:besideY,bottom:besideY+sideHeight})))
    return {side:'beside',x:besideX,y:besideY,room:bottom-top}

  const x=right-width
  const below=gaps(x,right,Math.max(top,anchor.bottom+verticalGap),bottom,obstacles)
  const above=(start:number)=>gaps(x,right,start,Math.min(bottom,anchor.top-verticalGap),obstacles).reverse()
  const up=above(top)
  const size=(r:{top:number;bottom:number})=>r.bottom-r.top
  const downFull=below.find(r=>size(r)>=height)
  if(downFull)return {side:'below',x,y:downFull.top,room:size(downFull)}
  // Stay below if two ordinary control rows can be shown. Local scrolling
  // is less disruptive than flipping a property window away from the caret.
  const downUsable=below.find(r=>size(r)>=Math.min(height,comfortableScrollRoom))
  if(downUsable)return {side:'below',x,y:downUsable.top,room:size(downUsable)}
  const upFull=up.find(r=>size(r)>=height)
  if(upFull)return {side:'above',x,y:upFull.bottom-height,room:size(upFull)}

  // Under extreme zoom a wrapped toolbar uses most of the iframe. Reclaim
  // its upper lane only when the writing pane cannot fit the form in either
  // direction. The caret/selection and neighboring controls stay protected.
  const aboveLanes=view.bottom-view.top<240&&top>frameMargin?above(frameMargin):up
  const floor=Math.min(height,minFieldRoom)
  const emergencyFull=aboveLanes.find(r=>size(r)>=height)
  if(emergencyFull)return {side:'above',x,y:emergencyFull.bottom-height,room:size(emergencyFull)}
  const best=(lanes:ReturnType<typeof gaps>)=>lanes.reduce((r,b)=>size(b)>size(r)?b:r,{top:0,bottom:0})
  const down=best(below),upPartial=best(aboveLanes)
  // Prefer below even when scroll is needed, but not a sliver that cannot
  // display a usable field. An active range must never be covered.
  if(size(down)>=floor)return {side:'below',x,y:down.top,room:size(down)}
  if(size(upPartial)>=floor)return {side:'above',x,y:upPartial.top,room:size(upPartial)}
  if(anchor.selection)return
  if(size(upPartial)>size(down)&&size(upPartial)>=24)return {side:'above',x,y:upPartial.top,room:size(upPartial)}
  if(size(down)>=24)return {side:'below',x,y:down.top,room:size(down)}
}
