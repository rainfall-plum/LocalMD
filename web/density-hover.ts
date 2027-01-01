/** Short, bounded pointer tolerance for a leftward flyout. No DOM reads here. */
export const hoverLeaveGrace = 350
export const hoverTransitLimit = 700
export const hoverMotionFresh = 125
const corridorSlop = 18
type Point = {x:number;y:number}
type FlyoutEdge = {right:number;top:number;bottom:number}

/** Triangle from the pointer's departure point to the flyout's near edge,
 * widened slightly for hand jitter and a fractional-pixel scrollbar/bridge.
 * Unlike a rectangular hit region this does not indefinitely hold an unrelated
 * parent row open while the pointer moves vertically or to the right.
 */
export function inDensityTransit(start:Point,current:Point,flyout:FlyoutEdge):boolean {
  const span=start.x-flyout.right
  if(span<=0||current.x>start.x+3||current.x<flyout.right-corridorSlop)return false
  const progress=Math.max(0,Math.min(1,(start.x-current.x)/span))
  const top=start.y+(Math.min(start.y,flyout.top)-start.y)*progress-corridorSlop
  const bottom=start.y+(Math.max(start.y,flyout.bottom)-start.y)*progress+corridorSlop
  return current.y>=top&&current.y<=bottom
}
