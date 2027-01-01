/** Natural placement of a complete WYS list action row in iframe CSS pixels.
 * The second-stage selection-pair solver still owns all visual translation. */
export type TaskStripRect=Readonly<{left:number;right:number;top:number;bottom:number}>
type Anchor=TaskStripRect&{lineCenter:number}
type Size=Readonly<{width:number;height:number}>
export type TaskStripPlacement=Readonly<{side:'beside'|'above'|'below';x:number;y:number;room:number}>
const clear=6,inlineGap=12
const clip=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max))
const finiteRect=(r:TaskStripRect)=>[r.left,r.right,r.top,r.bottom].every(Number.isFinite)&&r.right>=r.left&&r.bottom>=r.top
export function placeTaskStrip(view:TaskStripRect,anchor:Anchor,panel:Size,controls:readonly TaskStripRect[],text:readonly TaskStripRect[]=[]):TaskStripPlacement|undefined{
  const {left,right,top,bottom}=view,{width,height}=panel
  if(!finiteRect(view)||!finiteRect(anchor)||!Number.isFinite(anchor.lineCenter)||!Number.isFinite(width)||!Number.isFinite(height)||
     width<=0||height<=0||width>right-left||height>bottom-top||controls.some(r=>!finiteRect(r)))return
  const boxes=[anchor,...controls,...text]
  // At a given height each intersecting painted rectangle excludes an X
  // interval for the FULL strip. Jump over such intervals, not over the LI.
  function slot(y:number,minX:number,fromRight:boolean){
    let x=fromRight?right-width:minX
    if(y<top||y+height>bottom||x<minX||x+width>right)return
    const rows=boxes.filter(r=>r.top-clear<y+height&&r.bottom+clear>y)
      .sort((a,b)=>fromRight?b.right-a.right:a.left-b.left)
    for(const r of rows){
      if(x<r.right+clear&&x+width>r.left-clear)x=fromRight?r.left-clear-width:r.right+clear
      if(x<minX||x+width>right)return
    }
    return x
  }
  const y=clip(anchor.lineCenter-height/2,top,bottom-height)
  const beside=slot(y,Math.max(left,anchor.right+inlineGap),false)
  if(beside!==undefined)return {side:'beside',x:beside,y,room:height}
  // A button row is taller than the font. Move it a few pixels along
  // this same line if that clears just the previous/next row's glyphs.
  const adjust=Math.min(8,(anchor.bottom-anchor.top)/2)
  if(anchor.right+inlineGap+width<=right){
    const contact=new Set<number>()
    for(const b of boxes){contact.add(b.bottom+clear);contact.add(b.top-clear-height)}
    for(const yy of [...contact].filter(v=>Math.abs(v-y)<=adjust).sort((a,b)=>Math.abs(a-y)-Math.abs(b-y))){
      const x=slot(yy,Math.max(left,anchor.right+inlineGap),false)
      if(x!==undefined)return {side:'beside',x,y:yy,room:height}
    }
  }
  // No left gutter candidate, even if the hanging marker is far inside a
  // deeply nested item. Fallbacks stay in the lane at/right of its start.
  const minX=Math.max(left,anchor.left),up=anchor.top-clear-height,down=anchor.bottom+clear
  const tryY=(y:number,side:'above'|'below')=>{
    const x=slot(y,minX,true)
    if(x!==undefined)return {side,x,y,room:height}
  }
  let result=tryY(up,'above')??tryY(down,'below')
  if(result)return result
  // If an adjacent line fills the first shelf, a near edge of another
  // obstacle can open a shelf. Far-off positions outside the measured
  // neighborhood are not candidates.
  const ys=new Set<number>([top,bottom-height])
  for(const r of boxes){ys.add(r.top-clear-height);ys.add(r.bottom+clear)}
  for(const yy of [...ys].filter(i=>i>=top&&i+height<=bottom&&(i<=up||i>=down))
      .sort((a,b)=>Math.abs(a-y)-Math.abs(b-y)||a-b)){
    result=tryY(yy,yy<=up?'above':'below')
    if(result)return result
  }
}